/**
 * 3D 战术演示：演示视频导出（MP4）领域与编码模块。
 *
 * 领域规则（见 GLOSSARY.md「演示视频导出」与 ADR 0007）：
 * - 权限规则：导出视频（MP4）与保存到云端属于受保护操作，须满足账户门槛；未满足时只弹出登录门槛弹窗（页面无常驻登录入口），不启动导出或云端写入；
 * - 导出固定从 0s 到场景总时长 1 次完整回放，固定 30fps 逐帧时间步，循环/倍速/播放头不影响导出范围；
 * - 主路径 WebCodecs H.264（严禁 realtime 丢帧，默认编码 + 帧数严格校验 + 软编重编兜底）+ 自研零依赖 MP4 faststart 封装（moov 在 mdat 前）；
 * - 无 WebCodecs 时仅在浏览器确实支持 MP4 的 MediaRecorder 时回退（绝不把 WebM 改后缀冒充 MP4）；
 * - 两者皆不支持时抛出可读中文错误，不产出假 MP4。
 */

export const REPLAY_VIDEO_FPS = 30;
export const REPLAY_VIDEO_FALLBACK_BASENAME = 'tactics-replay';
export const REPLAY_VIDEO_DEFAULT_FILENAME = `${REPLAY_VIDEO_FALLBACK_BASENAME}.mp4`;

export type AccountProtectedAction = 'cloud-save' | 'mp4-export';

/**
 * 领域权限守卫：保存到云端与导出视频（MP4）仅允许处于账户登录态的用户执行。
 * 严格限定布尔 true（而非 truthy 对象），供 UI 入口与单元测试共同使用。
 */
export function isAccountProtectedActionAllowed(isAuthenticated: boolean): boolean {
  return isAuthenticated === true;
}

/** 未登录点击受保护操作时显示的完整通知提示（含「注册」「登录」明确引导）。 */
/** 登录门槛弹窗「去登录」跳转地址（带 next 回跳当前 /tactics 页面）。 */
export const ACCOUNT_GATE_LOGIN_HREF = '/login?no_intro=1&next=%2Ftactics%3Fno_intro%3D1';
/** 登录门槛弹窗「去注册」跳转地址（带 mode=register 直达注册页签并带 next 回跳 /tactics）。 */
export const ACCOUNT_GATE_REGISTER_HREF = '/login?mode=register&no_intro=1&next=%2Ftactics%3Fno_intro%3D1';

/** 登录门槛弹窗可读标题与说明文案（纯领域语义，不含任何自动执行承诺）。 */
export function accountGateDialogCopy(action: AccountProtectedAction): { title: string; description: string } {
  return {
    title: action === 'cloud-save' ? '登录后保存到云端' : '登录后导出视频',
    description:
      '保存到云端和导出视频（MP4）需先登录账户。完成登录或注册后将返回当前战术演示，本机草稿与场景保持不变，请再次点击对应按钮继续。',
  };
}

export interface ReplayVideoDimensions {
  width: number;
  height: number;
}

export interface ReplayExportEnvInfo {
  isCompactViewport: boolean;
  isMobileUserAgent: boolean;
  hardwareConcurrency?: number;
}

/** 默认 1920×1080；低性能移动端（窄屏视口或移动端低核心数）降为 1280×720。 */
export function defaultReplayVideoDimensions(env: ReplayExportEnvInfo): ReplayVideoDimensions {
  const cores = Number.isFinite(env.hardwareConcurrency) ? Number(env.hardwareConcurrency) : 8;
  if (env.isCompactViewport || (env.isMobileUserAgent && cores <= 4)) {
    return { width: 1280, height: 720 };
  }
  return { width: 1920, height: 1080 };
}

/** 场景总时长对应的精确帧数（duration 为 0.1s 精度时 duration × 30 必为整数，严格无误差）。 */
export function computeReplayFrameCount(durationSeconds: number, fps = REPLAY_VIDEO_FPS): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error('演示时长无效，无法导出视频。');
  }
  return Math.max(1, Math.round(durationSeconds * fps));
}

/** 清洗演示标题用于 MP4 文件名：去非法字符/控制字符、去首尾点空格，空标题回退 tactics-replay.mp4。 */
export function replayVideoFileName(title: unknown): string {
  const raw = typeof title === 'string' ? title : '';
  const withoutExt = raw.replace(/\.mp4$/i, '').trim();
  const cleaned = withoutExt
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.-]+|[\s.-]+$/g, '')
    .slice(0, 80)
    .replace(/[\s.-]+$/g, '');
  const hasMeaningfulChars = /[^\s.-]/.test(cleaned);
  return `${hasMeaningfulChars ? cleaned : REPLAY_VIDEO_FALLBACK_BASENAME}.mp4`;
}

export type ReplayExportMethod = 'webcodecs' | 'mediarecorder';

export class ReplayExportCancelledError extends Error {
  constructor(message = '已取消视频导出') {
    super(message);
    this.name = 'ReplayExportCancelledError';
  }
}

// ---------------------------------------------------------------------------
// MP4 box 构建工具
// ---------------------------------------------------------------------------

function ascii4(tag: string): Uint8Array {
  return new Uint8Array([
    tag.charCodeAt(0),
    tag.charCodeAt(1),
    tag.charCodeAt(2),
    tag.charCodeAt(3),
  ]);
}

function u32(value: number): number {
  return value >>> 0;
}

class ByteBuilder {
  private parts: Uint8Array[] = [];
  length = 0;

  pushBytes(bytes: Uint8Array): void {
    this.parts.push(bytes);
    this.length += bytes.byteLength;
  }

  pushU8(v: number): void {
    this.pushBytes(new Uint8Array([v & 0xff]));
  }

  pushU16(v: number): void {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v & 0xffff, false);
    this.pushBytes(b);
  }

  pushU24(v: number): void {
    this.pushU8((v >>> 16) & 0xff);
    this.pushU8((v >>> 8) & 0xff);
    this.pushU8(v & 0xff);
  }

  pushU32(v: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, u32(v), false);
    this.pushBytes(b);
  }

  pushI32(v: number): void {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setInt32(0, v | 0, false);
    this.pushBytes(b);
  }

  pushTag(tag: string): void {
    this.pushBytes(ascii4(tag));
  }

  pushZeros(count: number): void {
    this.pushBytes(new Uint8Array(Math.max(0, count)));
  }

  box(type: string, fill: (b: ByteBuilder) => void): void {
    const body = new ByteBuilder();
    fill(body);
    this.pushU32(body.length + 8);
    this.pushTag(type);
    this.pushBytes(body.toBytes());
  }

  toBytes(): Uint8Array {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.byteLength;
    }
    return out;
  }
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

const MATRIX_UNITY = [
  0x00010000, 0, 0,
  0, 0x00010000, 0,
  0, 0, 0x40000000,
];

export interface Mp4VideoSample {
  data: Uint8Array;
  timestampUs: number;
  durationUs: number;
  isKey: boolean;
}

export interface Mp4FaststartInput {
  samples: Mp4VideoSample[];
  width: number;
  height: number;
  fps?: number;
  avcCDescription?: Uint8Array | null;
}

/**
 * 严格按 4 字节大端长度前缀解析 AVCC 访问单元。
 * 必须满足：长度链每一步 n >= 2 且边界闭合、恰好步进到 byteLength、所有 NAL forbidden_zero_bit 为 0 且类型合法(1..23)。
 * 只有完全自洽才认定为 AVCC —— 绝不因“首 3 字节恰好是 00 00 01”把长度在 256..511 字节的 AVCC slice 误判为 Annex-B！
 */
function tryParseAvccNalus(data: Uint8Array): Uint8Array[] | null {
  if (data.byteLength < 6) return null;
  const nalus: Uint8Array[] = [];
  let offset = 0;
  while (offset < data.byteLength) {
    if (offset + 4 > data.byteLength) return null;
    const n = ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;
    if (n < 2 || offset + 4 + n > data.byteLength) return null;
    const nalu = data.subarray(offset + 4, offset + 4 + n);
    if ((nalu[0] & 0x80) !== 0) return null;
    const t = nalu[0] & 0x1f;
    if (t < 1 || t > 23) return null;
    nalus.push(nalu);
    offset += 4 + n;
  }
  if (offset !== data.byteLength || nalus.length === 0) return null;
  return nalus;
}

/** 精确扫描 Annex-B 起始码（3 字节或 4 字节），命中后整段跳过起始码，绝不重复匹配同一前缀。 */
function findAnnexBStartCodes(data: Uint8Array): Array<{ start: number; codeLength: number }> {
  const codes: Array<{ start: number; codeLength: number }> = [];
  let i = 0;
  const len = data.byteLength;
  while (i + 2 < len) {
    if (data[i] === 0 && data[i + 1] === 0) {
      if (data[i + 2] === 1) {
        codes.push({ start: i, codeLength: 3 });
        i += 3;
        continue;
      }
      if (i + 3 < len && data[i + 2] === 0 && data[i + 3] === 1) {
        codes.push({ start: i, codeLength: 4 });
        i += 4;
        continue;
      }
    }
    i += 1;
  }
  return codes;
}

function packNalusToAvcc(nalus: Uint8Array[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const nalu of nalus) {
    const hdr = new Uint8Array(4);
    new DataView(hdr.buffer).setUint32(0, nalu.byteLength, false);
    parts.push(hdr, nalu);
  }
  return concatBytes(parts);
}

function dedupeNalus(nalus: Uint8Array[]): Uint8Array[] {
  const seen = new Set<string>();
  const out: Uint8Array[] = [];
  for (const n of nalus) {
    let key = '';
    for (let i = 0; i < n.byteLength; i++) key += n[i].toString(16).padStart(2, '0');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

/**
 * 将一个编码 chunk（AVCC 或 Annex-B）规范为 MP4 sample 字节，并把其中的 SPS/PPS 收集到外部列表（按内容去重）。
 * SPS/PPS 不重复写入 MP4 sample，统一由 stsd 的 avcC 参数集提供（符合 ISO/IEC 14496-15 推荐布局）。
 */
function normalizeChunkToAvccSample(data: Uint8Array, spsSink: Uint8Array[], ppsSink: Uint8Array[]): Uint8Array {
  const avccNalus = tryParseAvccNalus(data);
  let displayNalus: Uint8Array[] | null = null;
  if (avccNalus) {
    // 严格自洽 AVCC：保持原 NAL 字节零改动
    const filtered = avccNalus.filter((n) => {
      const t = n[0] & 0x1f;
      if (t === 7) { spsSink.push(n); return false; }
      if (t === 8) { ppsSink.push(n); return false; }
      return true;
    });
    if (filtered.length === avccNalus.length) return data.slice();
    displayNalus = filtered;
  } else {
    const codes = findAnnexBStartCodes(data);
    if (codes.length === 0) {
      throw new Error('视频编码数据既不是合法 AVCC 也不是有效 Annex-B 格式，无法封装 MP4。');
    }
    const filtered: Uint8Array[] = [];
    for (let idx = 0; idx < codes.length; idx++) {
      const c = codes[idx];
      const nalStart = c.start + c.codeLength;
      let nalEnd = idx + 1 < codes.length ? codes[idx + 1].start : data.byteLength;
      // 去掉紧邻下一个 start code 的前导 zero_byte（不剥 NAL 自身的非零尾部字节）
      while (nalEnd > nalStart && data[nalEnd - 1] === 0) nalEnd -= 1;
      if (nalEnd <= nalStart) continue;
      const nalu = data.subarray(nalStart, nalEnd);
      const t = nalu[0] & 0x1f;
      if (t === 7) spsSink.push(nalu);
      else if (t === 8) ppsSink.push(nalu);
      else filtered.push(nalu);
    }
    displayNalus = filtered;
  }
  if (!displayNalus || displayNalus.length === 0) {
    throw new Error('视频帧中缺少有效图像 NAL 数据，无法封装 MP4。');
  }
  return packNalusToAvcc(displayNalus);
}

function buildAvcCPayloadFromSpsPps(sps: Uint8Array[], pps: Uint8Array[]): Uint8Array {
  if (!sps.length || !pps.length) {
    throw new Error('缺少 H.264 SPS/PPS 解码参数，无法封装 MP4。');
  }
  const b = new ByteBuilder();
  // configurationVersion=1, profile, profile_compatibility, level 取第一个 SPS 的 1..3 字节
  b.pushU8(1);
  b.pushU8(sps[0][1]);
  b.pushU8(sps[0][2]);
  b.pushU8(sps[0][3]);
  b.pushU8(0xff); // lengthSizeMinusOne = 3（4 字节长度）
  b.pushU8(0xe0 | Math.min(31, sps.length)); // numOfSequenceParameterSets
  for (const s of sps) {
    b.pushU16(s.byteLength);
    b.pushBytes(s);
  }
  b.pushU8(pps.length);
  for (const p of pps) {
    b.pushU16(p.byteLength);
    b.pushBytes(p);
  }
  return b.toBytes();
}

function buildStts(b: ByteBuilder, deltas: number[]): void {
  const runs: Array<{ count: number; delta: number }> = [];
  for (const d of deltas) {
    const last = runs[runs.length - 1];
    if (last && last.delta === d) last.count += 1;
    else runs.push({ count: 1, delta: d });
  }
  b.box('stts', (x) => {
    x.pushU32(0); // version + flags
    x.pushU32(runs.length);
    for (const r of runs) {
      x.pushU32(r.count);
      x.pushU32(r.delta);
    }
  });
}

function buildCtts(b: ByteBuilder, offsets: number[]): void {
  const runs: Array<{ count: number; offset: number }> = [];
  for (const o of offsets) {
    const last = runs[runs.length - 1];
    if (last && last.offset === o) last.count += 1;
    else runs.push({ count: 1, offset: o });
  }
  b.box('ctts', (x) => {
    x.pushU32(1 << 24); // version = 1（支持有符号 int32 偏移）
    x.pushU32(runs.length);
    for (const r of runs) {
      x.pushU32(r.count);
      x.pushI32(r.offset);
    }
  });
}

/**
 * 构建 faststart MP4（ftyp + moov 在 mdat 前 + mdat），仅视频轨、H.264、无音频。
 * 采用「1 sample = 1 chunk」布局，stsc 固定一项，stco 记录每个 sample 的绝对文件偏移。
 */
export function buildMp4Faststart(input: Mp4FaststartInput): Uint8Array {
  const { width, height, samples } = input;
  const fps = input.fps ?? REPLAY_VIDEO_FPS;
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('视频帧率无效。');
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 16) {
    throw new Error('视频分辨率无效。');
  }
  if (samples.length === 0) throw new Error('没有可封装的视频帧。');

  const preparedSamples: Uint8Array[] = [];
  const collectedSps: Uint8Array[] = [];
  const collectedPps: Uint8Array[] = [];
  for (const s of samples) {
    if (!s.data || s.data.byteLength === 0) throw new Error('存在空的视频帧数据，无法导出 MP4。');
    preparedSamples.push(normalizeChunkToAvccSample(s.data, collectedSps, collectedPps));
  }
  let avcCPayload: Uint8Array | null = input.avcCDescription && input.avcCDescription.byteLength >= 7 ? input.avcCDescription.slice() : null;
  if (!avcCPayload) {
    // 去重后的 SPS/PPS 构造统一 avcC（若首帧 Annex-B 中重复出现参数集，去重避免占位错误）
    avcCPayload = buildAvcCPayloadFromSpsPps(dedupeNalus(collectedSps), dedupeNalus(collectedPps));
  }

  const timescale = Math.round(fps * 1000);
  const nominalDelta = 1000; // timescale = fps * 1000 → 30fps 下每帧恰好 1000 刻度

  // samples 保持编码器输出顺序（即 MP4 mdat 要求的解码顺序 DTS）。
  // 离线逐帧以均匀 1/fps 送入解码器，因此解码时间轴严格均匀：dts_i = i * nominalDelta。
  const ptsTicks = samples.map((s) => Math.round((s.timestampUs * timescale) / 1_000_000));
  const minPts = Math.min(...ptsTicks);
  const ctsOffsets = ptsTicks.map((pts, i) => (pts - minPts) - i * nominalDelta);
  const hasCtts = ctsOffsets.some((o) => o !== 0);
  const dtsEnd = samples.length * nominalDelta;
  const totalDurationTicks = Math.max(
    dtsEnd,
    ...ptsTicks.map((pts) => (pts - minPts) + nominalDelta),
  );

  const buildMoov = (chunkOffsets: number[]): Uint8Array => {
    const b = new ByteBuilder();
    b.box('moov', (moov) => {
      moov.box('mvhd', (x) => {
        x.pushU32(0);
        x.pushU32(0); x.pushU32(0);
        x.pushU32(timescale);
        x.pushU32(totalDurationTicks);
        x.pushU32(0x00010000); // rate 1.0
        x.pushU16(0x0100); x.pushU16(0); // volume 1.0 + reserved
        x.pushZeros(8);
        for (const v of MATRIX_UNITY) x.pushU32(v);
        x.pushZeros(24);
        x.pushU32(2); // next_track_ID
      });

      moov.box('trak', (trak) => {
        trak.box('tkhd', (x) => {
          x.pushU32(0x00000003); // version 0, flags = enabled | in_movie
          x.pushU32(0); x.pushU32(0);
          x.pushU32(1); // track_ID
          x.pushU32(0);
          x.pushU32(totalDurationTicks);
          x.pushZeros(8);
          x.pushU16(0); x.pushU16(0); // layer, alternate_group
          x.pushU16(0); x.pushU16(0); // volume 0 (video), reserved
          for (const v of MATRIX_UNITY) x.pushU32(v);
          x.pushU32(width << 16);
          x.pushU32(height << 16);
        });

        trak.box('mdia', (mdia) => {
          mdia.box('mdhd', (x) => {
            x.pushU32(0);
            x.pushU32(0); x.pushU32(0);
            x.pushU32(timescale);
            x.pushU32(totalDurationTicks);
            x.pushU16(0x55c4); // 'und'
            x.pushU16(0);
          });
          mdia.box('hdlr', (x) => {
            x.pushU32(0); x.pushU32(0);
            x.pushTag('vide');
            x.pushZeros(12);
            x.pushBytes(new TextEncoder().encode('VideoHandler\0'));
          });
          mdia.box('minf', (minf) => {
            minf.box('vmhd', (x) => {
              x.pushU32(1);
              x.pushU16(0);
              x.pushZeros(6);
            });
            minf.box('dinf', (dinf) => {
              dinf.box('dref', (dref) => {
                dref.pushU32(0);
                dref.pushU32(1);
                dref.box('url ', (url) => { url.pushU32(1); }); // self-contained
              });
            });
            minf.box('stbl', (stbl) => {
              stbl.box('stsd', (stsd) => {
                stsd.pushU32(0);
                stsd.pushU32(1); // entry_count
                stsd.box('avc1', (avc1) => {
                  avc1.pushZeros(6);
                  avc1.pushU16(1); // data_reference_index
                  avc1.pushZeros(16);
                  avc1.pushU16(width);
                  avc1.pushU16(height);
                  avc1.pushU32(0x00480000); // 72 dpi
                  avc1.pushU32(0x00480000);
                  avc1.pushU32(0);
                  avc1.pushU16(1); // frame_count
                  const name = new TextEncoder().encode('H.264 Video');
                  avc1.pushU8(name.length);
                  avc1.pushBytes(name);
                  avc1.pushZeros(32 - 1 - name.length);
                  avc1.pushU16(0x0018); // depth 24
                  avc1.pushU16(0xffff); // pre_defined -1
                  avc1.box('avcC', (c) => { c.pushBytes(avcCPayload!); });
                });
              });
              buildStts(stbl, samples.map(() => nominalDelta));
              const nonKeyIndices: number[] = [];
              for (let i = 0; i < samples.length; i++) {
                if (!samples[i].isKey) nonKeyIndices.push(i + 1);
              }
              if (nonKeyIndices.length > 0) {
                stbl.box('stss', (stss) => {
                  stss.pushU32(0);
                  const keys = samples.map((s, i) => (s.isKey ? i + 1 : 0)).filter((n) => n > 0);
                  stss.pushU32(keys.length);
                  for (const k of keys) stss.pushU32(k);
                });
              }
              if (hasCtts) {
                buildCtts(stbl, ctsOffsets);
              }
              stbl.box('stsc', (stsc) => {
                stsc.pushU32(0);
                stsc.pushU32(1);
                stsc.pushU32(1);
                stsc.pushU32(1);
                stsc.pushU32(1);
              });
              stbl.box('stsz', (stsz) => {
                stsz.pushU32(0);
                stsz.pushU32(0); // variable sample size
                stsz.pushU32(preparedSamples.length);
                for (const p of preparedSamples) stsz.pushU32(p.byteLength);
              });
              stbl.box('stco', (stco) => {
                stco.pushU32(0);
                stco.pushU32(chunkOffsets.length);
                for (const off of chunkOffsets) stco.pushU32(off);
              });
            });
          });
        });
      });
    });
    return b.toBytes();
  };

  const ftypBuilder = new ByteBuilder();
  ftypBuilder.box('ftyp', (x) => {
    x.pushTag('isom');
    x.pushU32(0x00000200);
    x.pushTag('isom'); x.pushTag('iso2'); x.pushTag('avc1'); x.pushTag('mp41');
  });
  const ftypBytes = ftypBuilder.toBytes();

  // 先用占位偏移计算 moov 长度（固定 4 字节 stco 条目，与偏移值无关，长度严格不变）
  const dummyOffsets = new Array(preparedSamples.length).fill(0);
  const moovProbe = buildMoov(dummyOffsets);
  const firstSampleOffset = ftypBytes.byteLength + moovProbe.byteLength + 8;
  const realOffsets: number[] = [];
  let offset = firstSampleOffset;
  for (const p of preparedSamples) {
    realOffsets.push(offset);
    offset += p.byteLength;
  }
  const moovBytes = buildMoov(realOffsets);
  if (moovBytes.byteLength !== moovProbe.byteLength) {
    throw new Error('MP4 封装偏移计算不一致。');
  }

  const mdatTotalSize = 8 + preparedSamples.reduce((sum, p) => sum + p.byteLength, 0);
  const mdatHeader = new ByteBuilder();
  mdatHeader.pushU32(mdatTotalSize);
  mdatHeader.pushTag('mdat');

  return concatBytes([ftypBytes, moovBytes, mdatHeader.toBytes(), ...preparedSamples]);
}

// ---------------------------------------------------------------------------
// 编码策略探测与导出执行
// ---------------------------------------------------------------------------

const H264_CODEC_CANDIDATES = [
  'avc1.640028', // High@4.0（覆盖 1080p30）
  'avc1.420028', // Main@4.0
  'avc1.4d0028', // Main 变体兜底
  'avc1.64001f', // High@3.1
  'avc1.42001f', // Main@3.1
  'avc1.42e028', // Constrained Baseline@4.0
  'avc1.42e01f', // Constrained Baseline@3.1
  'avc1.42e01e', // Constrained Baseline@3.0
];

const MP4_MEDIARECORDER_MIMES = [
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4;codecs=avc1',
  'video/mp4',
];

export interface ResolvedWebCodecsConfig {
  codec: string;
  width: number;
  height: number;
  framerate: number;
  bitrate: number;
  latencyMode?: 'quality' | 'realtime';
  hardwareAcceleration?: 'prefer-hardware' | 'prefer-software';
}

/**
 * 解析 WebCodecs 编码配置优先级列表（绝不使用允许丢帧的 'realtime' 模式）：
 * 1. 硬编默认模式（实测吞吐最高、默认非实时丢帧策略）；
 * 2. 硬编显式 quality 模式；
 * 3. 软编默认模式与 quality 模式（兜底防硬编特定场景丢帧）。
 * 所有候选都经过编码后 samples.length === frameCount 严格完整性复核。
 */
async function resolveWebCodecsConfigCandidates(width: number, height: number, fps: number): Promise<ResolvedWebCodecsConfig[]> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return [];
  if (typeof VideoEncoder.isConfigSupported !== 'function') return [];
  const bitrate = width >= 1920 ? 6_000_000 : 4_000_000;
  const variants: Array<Partial<ResolvedWebCodecsConfig>> = [
    { hardwareAcceleration: 'prefer-hardware' },
    { hardwareAcceleration: 'prefer-software' },
  ];
  const found: ResolvedWebCodecsConfig[] = [];
  const seen = new Set<string>();
  for (const variant of variants) {
    for (const codec of H264_CODEC_CANDIDATES) {
      const cfg: ResolvedWebCodecsConfig = {
        codec, width, height, framerate: fps, bitrate,
        ...variant,
      };
      const key = `${cfg.codec}|${cfg.hardwareAcceleration || ''}`;
      if (seen.has(key)) continue;
      try {
        const res = await VideoEncoder.isConfigSupported(cfg);
        if (res.supported) {
          seen.add(key);
          found.push(cfg);
          break; // 每个 hardwareAcceleration 档位取首个支持的 H.264 profile 即可
        }
      } catch {
        // 继续尝试下一个 codec 候选
      }
    }
  }
  return found;
}

async function resolveWebCodecsConfig(width: number, height: number, fps: number): Promise<ResolvedWebCodecsConfig | null> {
  const list = await resolveWebCodecsConfigCandidates(width, height, fps);
  return list[0] ?? null;
}

function findSupportedMp4MimeForRecorder(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  if (typeof MediaRecorder.isTypeSupported !== 'function') return null;
  for (const mime of MP4_MEDIARECORDER_MIMES) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      // 继续尝试
    }
  }
  return null;
}

export interface ReplayExportAvailability {
  supported: boolean;
  method: ReplayExportMethod | null;
  reason?: string;
}

export async function probeReplayExportAvailability(width: number, height: number, fps = REPLAY_VIDEO_FPS): Promise<ReplayExportAvailability> {
  const wc = await resolveWebCodecsConfig(width, height, fps);
  if (wc) return { supported: true, method: 'webcodecs' };
  const mime = findSupportedMp4MimeForRecorder();
  if (mime) return { supported: true, method: 'mediarecorder' };
  return {
    supported: false,
    method: null,
    reason: '当前浏览器不支持导出 MP4 视频（缺少 WebCodecs H.264 编码与 MP4 录制能力）。请使用最新版 Chrome、Edge 或 Safari 后重试。',
  };
}

function yieldToMain(): Promise<void> {
  // 用 MessageChannel 做真正的 0ms 宏任务让出，避免浏览器对连续嵌套 setTimeout(0) 强制钳制为 4ms/1000ms
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); port2.close(); resolve(); };
    port2.postMessage(null);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

class FrameCountMismatchError extends Error {
  constructor(expected: number, actual: number) {
    super(`视频编码器输出帧数不完整（应 ${expected} 帧，实得 ${actual} 帧）。`);
    this.name = 'FrameCountMismatchError';
  }
}

export interface ExportReplayMp4Options {
  duration: number;
  title: string;
  /**
   * 给定固定场景时间 t（秒）与目标分辨率，返回已经渲染好该时刻干净画面的 2D canvas。
   * 相同 canvas 实例可被重复返回（WebCodecs 会在 encode 内拷贝/引用帧数据，立即 close 后复用安全）。
   */
  renderFrame: (timeSeconds: number, dims: ReplayVideoDimensions) => HTMLCanvasElement | Promise<HTMLCanvasElement>;
  fps?: number;
  dimensions?: ReplayVideoDimensions;
  signal?: AbortSignal;
  onProgress?: (progress01: number) => void;
}

export interface ReplayExportResult {
  blob: Blob;
  fileName: string;
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  method: ReplayExportMethod;
}

async function encodeWithWebCodecs(
  cfg: ResolvedWebCodecsConfig,
  fps: number,
  frameCount: number,
  durationSeconds: number,
  fileName: string,
  dims: ReplayVideoDimensions,
  renderFrame: ExportReplayMp4Options['renderFrame'],
  signal: AbortSignal | undefined,
  onProgress: ((p: number) => void) | undefined,
): Promise<ReplayExportResult> {
  const samples: Mp4VideoSample[] = [];
  let avcCDescription: Uint8Array | null = null;
  let encoderError: unknown = null;

  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      const buf = new ArrayBuffer(chunk.byteLength);
      chunk.copyTo(buf);
      const description = metadata?.decoderConfig?.description;
      if (description && description.byteLength > 0) {
        // description 可能是 ArrayBuffer 或 ArrayBufferView（如 Uint8Array）
        const view = description as ArrayBuffer | ArrayBufferView;
        if (ArrayBuffer.isView(view)) {
          avcCDescription = new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
        } else {
          avcCDescription = new Uint8Array(view.slice(0));
        }
      }
      samples.push({
        data: new Uint8Array(buf),
        timestampUs: chunk.timestamp,
        durationUs: chunk.duration ?? Math.round(1_000_000 / fps),
        isKey: chunk.type === 'key',
      });
    },
    error: (e) => { encoderError = e; },
  });

  try {
    encoder.configure(cfg as VideoEncoderConfig);
    for (let i = 0; i < frameCount; i++) {
      if (signal?.aborted) throw new ReplayExportCancelledError();
      if (encoderError) throw encoderError instanceof Error ? encoderError : new Error(String(encoderError));
      while (encoder.encodeQueueSize > 6) {
        if (signal?.aborted) throw new ReplayExportCancelledError();
        if (encoderError) throw encoderError instanceof Error ? encoderError : new Error(String(encoderError));
        if (encoder.state !== 'configured') throw new Error('视频编码器状态异常中止，导出已终止。');
        // dequeue 事件或 MessageChannel 兜底立即唤醒（无 40ms 干等、无嵌套 timer 4ms 钳制）
        await new Promise<void>((resolve) => {
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            encoder.removeEventListener('dequeue', finish);
            port1.onmessage = null;
            port1.close();
            port2.close();
            resolve();
          };
          const { port1, port2 } = new MessageChannel();
          encoder.addEventListener('dequeue', finish, { once: true });
          port1.onmessage = () => setTimeout(finish, 8); // 若 8ms 内无 dequeue 则再次检查队列
          port2.postMessage(null);
          // 立即再检查一次，若队列已排空直接返回
          if (encoder.encodeQueueSize <= 6) finish();
        });
      }

      const t = Math.min(durationSeconds, i / fps);
      const canvas = await renderFrame(t, dims);
      if (signal?.aborted) throw new ReplayExportCancelledError();
      if (encoderError) throw encoderError instanceof Error ? encoderError : new Error(String(encoderError));

      const timestampUs = Math.round((i * 1_000_000) / fps);
      const durationUs = Math.round(1_000_000 / fps);
      const vf = new VideoFrame(canvas, { timestamp: timestampUs, duration: durationUs });
      try {
        encoder.encode(vf, { keyFrame: i % (fps * 2) === 0 });
      } finally {
        vf.close();
      }
      onProgress?.(Math.min(0.95, ((i + 1) / frameCount) * 0.95));
      await yieldToMain();
    }

    await encoder.flush();
    if (signal?.aborted) throw new ReplayExportCancelledError();
    if (encoderError) throw encoderError instanceof Error ? encoderError : new Error(String(encoderError));

    // quality 模式禁止丢帧：若 flush 后仍有异步输出在途，短暂等待到样本数齐，仍不齐则明确报错不产出坏视频
    const waitDeadline = performance.now() + 3000;
    while (samples.length < frameCount && performance.now() < waitDeadline) {
      await sleep(20);
      if (encoderError) throw encoderError instanceof Error ? encoderError : new Error(String(encoderError));
    }
    if (samples.length !== frameCount) {
      throw new FrameCountMismatchError(frameCount, samples.length);
    }

    const mp4 = buildMp4Faststart({
      samples,
      width: dims.width,
      height: dims.height,
      fps,
      avcCDescription,
    });
    onProgress?.(1);
    return {
      blob: new Blob([mp4 as BlobPart], { type: 'video/mp4' }),
      fileName,
      width: dims.width,
      height: dims.height,
      fps,
      frameCount,
      method: 'webcodecs',
    };
  } finally {
    if (encoder.state !== 'closed') {
      try { encoder.close(); } catch { /* 忽略关闭异常 */ }
    }
  }
}

async function encodeWithMp4MediaRecorder(
  mimeType: string,
  fps: number,
  frameCount: number,
  durationSeconds: number,
  fileName: string,
  dims: ReplayVideoDimensions,
  renderFrame: ExportReplayMp4Options['renderFrame'],
  signal: AbortSignal | undefined,
  onProgress: ((p: number) => void) | undefined,
): Promise<ReplayExportResult> {
  // 先用第一帧建立 2D 画布供 captureStream 捕获
  const firstCanvas = await renderFrame(0, dims);
  const stream = firstCanvas.captureStream(0);
  const tracks = stream.getVideoTracks();
  const videoTrack = tracks[0] as (MediaStreamTrack & { requestFrame?: () => void }) | undefined;

  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: dims.width >= 1920 ? 6_000_000 : 4_000_000,
  });

  let stopError: unknown = null;
  const stopped = new Promise<void>((resolve) => {
    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onerror = () => { stopError = new Error('浏览器 MP4 录制过程中发生编码错误。'); };
    recorder.onstop = () => resolve();
  });

  const cleanupTracks = () => { for (const t of tracks) t.stop(); };

  try {
    recorder.start(200);
    let wallBase = performance.now();
    for (let i = 0; i < frameCount; i++) {
      if (signal?.aborted || stopError) {
        if (recorder.state !== 'inactive') recorder.stop();
        await stopped.catch(() => {});
        cleanupTracks();
        if (signal?.aborted) throw new ReplayExportCancelledError();
        throw stopError;
      }
      const t = i === 0 ? 0 : Math.min(durationSeconds, i / fps);
      if (i > 0) await renderFrame(t, dims);
      if (videoTrack && typeof videoTrack.requestFrame === 'function') videoTrack.requestFrame();
      onProgress?.(Math.min(0.98, ((i + 1) / frameCount) * 0.98));

      // 对齐实时 30fps 节拍，避免 MediaRecorder 把慢速逐帧渲染录成慢动作长片
      const nextTarget = wallBase + ((i + 1) * 1000) / fps;
      const now = performance.now();
      const lag = now - wallBase;
      if (lag > (1000 / fps) * 4) {
        // 严重掉帧时重置节拍基准，避免一次性狂补帧挤在一起导致时间戳重复
        wallBase = now;
      } else if (nextTarget > now) {
        await sleep(nextTarget - now);
      }
      if (i % 4 === 0) await yieldToMain();
    }
    if (recorder.state !== 'inactive') recorder.stop();
    await stopped;
    cleanupTracks();
    if (signal?.aborted) throw new ReplayExportCancelledError();
    if (stopError) throw stopError;

    const blob = new Blob(chunks, { type: 'video/mp4' });
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    const ftyp = head.byteLength >= 8 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70;
    if (!ftyp || blob.size < 64) {
      throw new Error('浏览器录制结果不是有效的 MP4 文件，已停止导出（未生成假 MP4）。');
    }
    onProgress?.(1);
    return {
      blob,
      fileName,
      width: dims.width,
      height: dims.height,
      fps,
      frameCount,
      method: 'mediarecorder',
    };
  } finally {
    cleanupTracks();
  }
}

export async function exportReplayMp4(options: ExportReplayMp4Options): Promise<ReplayExportResult> {
  const fps = options.fps ?? REPLAY_VIDEO_FPS;
  const dims = options.dimensions ?? { width: 1920, height: 1080 };
  const duration = options.duration;
  const frameCount = computeReplayFrameCount(duration, fps);
  const fileName = replayVideoFileName(options.title);

  const wcConfigs = await resolveWebCodecsConfigCandidates(dims.width, dims.height, fps);
  if (wcConfigs.length > 0) {
    // 依次尝试候选配置：若硬编出现意外丢帧（帧数不齐），自动换下一个候选（软编兜底）重编码，绝不输出残缺视频
    let lastFrameErr: FrameCountMismatchError | null = null;
    for (const cfg of wcConfigs) {
      try {
        return await encodeWithWebCodecs(
          cfg, fps, frameCount, duration, fileName, dims,
          options.renderFrame, options.signal, options.onProgress,
        );
      } catch (error) {
        if (options.signal?.aborted || error instanceof ReplayExportCancelledError) throw error;
        if (error instanceof FrameCountMismatchError) {
          lastFrameErr = error;
          continue; // 尝试下一个编码配置候选
        }
        throw error;
      }
    }
    if (lastFrameErr) {
      throw new Error(`${lastFrameErr.message}已尝试备用编码器仍不完整，请稍后重试。`);
    }
  }
  const mime = findSupportedMp4MimeForRecorder();
  if (mime) {
    return encodeWithMp4MediaRecorder(
      mime, fps, frameCount, duration, fileName, dims,
      options.renderFrame, options.signal, options.onProgress,
    );
  }
  throw new Error(
    '当前浏览器不支持导出 MP4 视频（缺少 WebCodecs H.264 编码与 MP4 录制能力）。请使用最新版 Chrome、Edge 或 Safari 后重试。',
  );
}

/** 触发浏览器下载（与导出数据解耦，只下载已经生成好的 Blob）。 */
export function downloadReplayBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

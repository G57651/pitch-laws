import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadModules() {
  const r = await build({
    stdin: {
      contents: `
        export * from './src/lib/replay-export.ts';
        export * from './src/lib/tactics.ts';
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`);
}

const m = await loadModules();

// --- 极简 MP4 box 读取器（用于严格断言二进制布局） ---
function readBoxes(buf, start = 0, end = buf.byteLength) {
  const boxes = [];
  let offset = start;
  while (offset + 8 <= end) {
    const dv = new DataView(buf.buffer, buf.byteOffset + offset, buf.byteLength - offset);
    let size = dv.getUint32(0, false);
    const type = String.fromCharCode(buf[offset + 4], buf[offset + 5], buf[offset + 6], buf[offset + 7]);
    let headerSize = 8;
    if (size === 1) {
      const big = dv.getBigUint64(8, false);
      size = Number(big);
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    assert.ok(size >= headerSize, `box ${type} size ${size} must be >= header ${headerSize}`);
    assert.ok(offset + size <= end, `box ${type} must fit inside parent range`);
    boxes.push({ type, start: offset, size, bodyStart: offset + headerSize, end: offset + size });
    offset += size;
  }
  assert.equal(offset, end, 'boxes must fill parent without trailing bytes');
  return boxes;
}

function findBox(buf, parentStart, parentEnd, pathTypes) {
  let s = parentStart, e = parentEnd, found = null;
  for (const t of pathTypes) {
    const boxes = readBoxes(buf, s, e);
    found = boxes.find((b) => b.type === t);
    assert.ok(found, `expected box path ${pathTypes.join('/')} (missing ${t})`);
    s = found.bodyStart;
    e = found.end;
  }
  return found;
}

function makeValidAvcCPayload() {
  const sps = new Uint8Array([0x67, 0x42, 0xe0, 0x1e, 0xda, 0x02, 0x80, 0xf6, 0x88]); // 伪 SPS（NAL type 7）
  const pps = new Uint8Array([0x68, 0xce, 0x38, 0x80]); // 伪 PPS（NAL type 8）
  const out = new Uint8Array(11 + sps.length + pps.length);
  const dv = new DataView(out.buffer);
  out[0] = 1; out[1] = 0x42; out[2] = 0xe0; out[3] = 0x1e;
  out[4] = 0xff; out[5] = 0xe1;
  dv.setUint16(6, sps.length, false);
  out.set(sps, 8);
  let p = 8 + sps.length;
  out[p++] = 1;
  dv.setUint16(p, pps.length, false); p += 2;
  out.set(pps, p);
  return out;
}

function fakeAvccSample(naluBytes, isKey = false) {
  const header = new Uint8Array(4);
  new DataView(header.buffer).setUint32(0, naluBytes.length, false);
  const data = new Uint8Array(4 + naluBytes.length);
  data.set(header, 0);
  data.set(naluBytes, 4);
  return { data, isKey };
}

test('MP4 faststart muxer：moov 在 mdat 前、30fps 精确时长帧数、无音轨、stco 偏移完全自洽', () => {
  const fps = 30;
  const frameCount = m.computeReplayFrameCount(12, fps);
  assert.equal(frameCount, 360);
  const samples = Array.from({ length: frameCount }, (_, i) =>
    fakeAvccSample(new Uint8Array([i === 0 || i % 60 === 0 ? 0x65 : 0x41, i & 0xff, 0xaa, 0x55]), i % 60 === 0),
  );
  for (let i = 0; i < samples.length; i++) {
    samples[i].timestampUs = Math.round((i * 1_000_000) / fps);
    samples[i].durationUs = Math.round(1_000_000 / fps);
  }

  const mp4 = m.buildMp4Faststart({
    samples, width: 1920, height: 1080, fps, avcCDescription: makeValidAvcCPayload(),
  });
  // 文件头 ftyp
  assert.equal(String.fromCharCode(mp4[4], mp4[5], mp4[6], mp4[7]), 'ftyp');
  const top = readBoxes(mp4);
  assert.deepEqual(top.map((b) => b.type), ['ftyp', 'moov', 'mdat'], 'faststart 必须 ftyp → moov → mdat');

  const [, moov, mdat] = top;
  const trakTypes = readBoxes(mp4, moov.bodyStart, moov.end).map((b) => b.type);
  assert.deepEqual(trakTypes, ['mvhd', 'trak'], 'moov 只含一个 mvhd 与一个视频 trak（无音频轨）');

  const mdia = findBox(mp4, moov.bodyStart, moov.end, ['trak', 'mdia']);
  const hdlr = findBox(mp4, mdia.bodyStart, mdia.end, ['hdlr']);
  const dv = new DataView(mp4.buffer, mp4.byteOffset, mp4.byteLength);
  assert.equal(String.fromCharCode(mp4[hdlr.bodyStart + 8], mp4[hdlr.bodyStart + 9], mp4[hdlr.bodyStart + 10], mp4[hdlr.bodyStart + 11]), 'vide');

  const mdhd = findBox(mp4, mdia.bodyStart, mdia.end, ['mdhd']);
  assert.equal(dv.getUint32(mdhd.bodyStart + 12, false), 30000, 'mdhd timescale = fps × 1000 = 30000');
  assert.equal(dv.getUint32(mdhd.bodyStart + 16, false), 360000, 'timescale=30000 时 12s 时长精确对应 360000 刻度（12.000s）');

  const stts = findBox(mp4, mdia.bodyStart, mdia.end, ['minf', 'stbl', 'stts']);
  assert.equal(dv.getUint32(stts.bodyStart + 4, false), 1, '固定帧率只产生 1 个 stts run');
  assert.equal(dv.getUint32(stts.bodyStart + 8, false), 360, 'stts sample_count = 360');
  assert.equal(dv.getUint32(stts.bodyStart + 12, false), 1000, 'stts sample_delta = 1000（1000/30000 = 1/30s）');

  const stsz = findBox(mp4, mdia.bodyStart, mdia.end, ['minf', 'stbl', 'stsz']);
  assert.equal(dv.getUint32(stsz.bodyStart + 8, false), 360, 'stsz sample_count = 360');

  const stco = findBox(mp4, mdia.bodyStart, mdia.end, ['minf', 'stbl', 'stco']);
  const chunkCount = dv.getUint32(stco.bodyStart + 4, false);
  assert.equal(chunkCount, 360, 'stco 记录 360 个 sample chunk');
  const firstOffset = dv.getUint32(stco.bodyStart + 8, false);
  assert.equal(firstOffset, ftypEnd(top) + moov.size + 8, '首个样本必须紧接 mdat 8 字节头之后');
  const lastOffset = dv.getUint32(stco.bodyStart + 8 + (chunkCount - 1) * 4, false);
  const lastSize = dv.getUint32(stsz.bodyStart + 12 + (chunkCount - 1) * 4, false);
  assert.equal(lastOffset + lastSize, mp4.byteLength, '末尾样本结束位置恰好等于文件总长');

  const stss = findBox(mp4, mdia.bodyStart, mdia.end, ['minf', 'stbl', 'stss']);
  const syncCount = dv.getUint32(stss.bodyStart + 4, false);
  assert.equal(syncCount, 6, '2s 一个关键帧共 6 个 IDR');
  assert.equal(dv.getUint32(stss.bodyStart + 8, false), 1, '第一个关键帧是第 1 帧（1-based）');

  // 不存在 ctts（无 B 帧时偏移全为 0）
  const stblBoxes = readBoxes(mp4, findBox(mp4, mdia.bodyStart, mdia.end, ['minf', 'stbl']).bodyStart, findBox(mp4, mdia.bodyStart, mdia.end, ['minf', 'stbl']).end);
  assert.ok(!stblBoxes.some((b) => b.type === 'ctts'), '无合成偏移时不应生成 ctts');
  void mdat;
});

function ftypEnd(top) {
  return top[0].end;
}

test('MP4 muxer 自动把 Annex-B 样本转成 AVCC 并从 SPS/PPS 生成 avcC', () => {
  // Annex-B: start code + SPS + start code + PPS + start code + IDR
  const sps = new Uint8Array([0x67, 0x42, 0xe0, 0x28, 0x95, 0xa8]); // NAL 7
  const pps = new Uint8Array([0x68, 0xce, 0x3c, 0x80]); // NAL 8
  const idr = new Uint8Array([0x65, 0x88, 0x84, 0x21, 0x7f]); // NAL 5
  const annex = new Uint8Array(4 + sps.length + 4 + pps.length + 4 + idr.length);
  let o = 0;
  for (const nalu of [sps, pps, idr]) {
    annex.set([0, 0, 0, 1], o); o += 4;
    annex.set(nalu, o); o += nalu.length;
  }
  const samples = Array.from({ length: 30 }, (_, i) => ({
    data: i === 0 ? annex : fakeAvccSample(new Uint8Array([0x41, 0x9a, 0x22])).data,
    timestampUs: Math.round((i * 1_000_000) / 30),
    durationUs: 33333,
    isKey: i === 0,
  }));
  const mp4 = m.buildMp4Faststart({ samples, width: 1280, height: 720, fps: 30 });
  assert.deepEqual(readBoxes(mp4).map((b) => b.type), ['ftyp', 'moov', 'mdat']);
  const mdia = findBox(mp4, readBoxes(mp4)[1].bodyStart, readBoxes(mp4)[1].end, ['trak', 'mdia']);
  const stsd = findBox(mp4, mdia.bodyStart, mdia.end, ['minf', 'stbl', 'stsd']);
  // stsd body: version/flags(4) + entry_count(4) = 8 → avc1 起点 bodyStart+8
  const avc1 = readBoxes(mp4, stsd.bodyStart + 8, stsd.end);
  assert.equal(avc1.length, 1);
  assert.equal(avc1[0].type, 'avc1');
  // avc1 固定 body 78 字节，紧跟 avcC box
  const avcCBox = readBoxes(mp4, avc1[0].bodyStart + 78, avc1[0].end);
  assert.equal(avcCBox.length, 1);
  assert.equal(avcCBox[0].type, 'avcC');
  // SPS/PPS 统一放入 avcC，MP4 sample 内只保留图像/SEI NAL（ISO 14496-15 标准布局，避免参数集重复污染）
  const avcCBytes = mp4.subarray(avcCBox[0].bodyStart, avcCBox[0].end);
  const hexOf = (arr) => Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  assert.ok(hexOf(avcCBytes).includes(hexOf(sps)) && hexOf(avcCBytes).includes(hexOf(pps)), 'avcC 中必须包含 Annex-B 提取出的 SPS 与 PPS');
  const stco = findBox(mp4, mdia.bodyStart, mdia.end, ['minf', 'stbl', 'stco']);
  const dv = new DataView(mp4.buffer, mp4.byteOffset, mp4.byteLength);
  const firstOffset = dv.getUint32(stco.bodyStart + 8, false);
  const firstSampleLen = new DataView(mp4.buffer, mp4.byteOffset + firstOffset, 4).getUint32(0, false);
  assert.equal(firstSampleLen, idr.length, 'sample 内首个 AVCC NAL 长度应等于 IDR 长度');
  assert.equal(mp4[firstOffset + 4], 0x65, 'sample 内首个 NAL 应为 IDR（0x65），SPS/PPS 不重复混入 sample');

  // 缺 avcC 且非 Annex-B 时必须明确拒绝，不能产出坏 MP4
  assert.throws(() => m.buildMp4Faststart({
    samples: [{ data: new Uint8Array([0, 0, 0, 2, 0x41, 0x80]), timestampUs: 0, durationUs: 33333, isKey: true }],
    width: 640, height: 360,
  }), /avcC|SPS\/PPS|解码参数/);
});

test('MP4 muxer 在存在合成时间偏移时生成 ctts version 1 并覆盖最晚显示结束时间', () => {
  // 模拟 3 帧解码顺序 timestamps（B 帧重排导致 PTS 非单调）
  const timestamps = [0, 66_667, 33_333];
  const samples = timestamps.map((ts, i) => ({ ...fakeAvccSample(new Uint8Array([0x65, i])), timestampUs: ts, durationUs: 33333, isKey: i === 0 }));
  const mp4 = m.buildMp4Faststart({ samples, width: 640, height: 360, fps: 30, avcCDescription: makeValidAvcCPayload() });
  const moov = readBoxes(mp4)[1];
  const mdia = findBox(mp4, moov.bodyStart, moov.end, ['trak', 'mdia']);
  const stbl = findBox(mp4, mdia.bodyStart, mdia.end, ['minf', 'stbl']);
  const ctts = readBoxes(mp4, stbl.bodyStart, stbl.end).find((b) => b.type === 'ctts');
  assert.ok(ctts, '存在合成偏移时必须写 ctts');
  const dv = new DataView(mp4.buffer, mp4.byteOffset, mp4.byteLength);
  assert.equal(dv.getUint8(ctts.bodyStart), 1, 'ctts 使用 version 1 有符号偏移');
  const mdhd = findBox(mp4, mdia.bodyStart, mdia.end, ['mdhd']);
  const mdhdDuration = dv.getUint32(mdhd.bodyStart + 16, false);
  assert.ok(mdhdDuration >= 3000, `mdhd 时长 ${mdhdDuration} 必须覆盖 3 帧显示结束`);
});

test('演示视频时长与帧数：固定 30fps、覆盖完整场景一遍、不受循环/播放头影响', () => {
  for (const [dur, expectedFrames] of [[12, 360], [2.5, 75], [3.3, 99], [12.1, 363], [20, 600]]) {
    const n = m.computeReplayFrameCount(dur, 30);
    assert.equal(n, expectedFrames);
    assert.equal(n / 30, dur, `帧数/30 必须精确等于场景总时长 ${dur}`);
  }
  assert.throws(() => m.computeReplayFrameCount(0), /演示时长无效/);
  assert.throws(() => m.computeReplayFrameCount(-2), /演示时长无效/);
  assert.throws(() => m.computeReplayFrameCount(Number.NaN), /演示时长无效/);
});

test('MP4 文件名清洗：过滤非法字符、去重后缀、空标题回退 tactics-replay.mp4', () => {
  assert.equal(m.replayVideoFileName(''), 'tactics-replay.mp4');
  assert.equal(m.replayVideoFileName('   '), 'tactics-replay.mp4');
  assert.equal(m.replayVideoFileName(null), 'tactics-replay.mp4');
  assert.equal(m.replayVideoFileName('///***???'), 'tactics-replay.mp4');
  assert.equal(m.replayVideoFileName('战术训练.mp4'), '战术训练.mp4');
  const tricky = m.replayVideoFileName('  /我的:战术?\\演示*<>|\u0001  ');
  assert.ok(tricky.endsWith('.mp4'));
  assert.ok(!/[\\/:*?"<>|\u0000-\u001f]/.test(tricky.slice(0, -4)), `文件名主干不能含非法字符: ${tricky}`);
  assert.ok(!tricky.startsWith('.mp4') && tricky.length > 4);
  const longName = m.replayVideoFileName('长'.repeat(200));
  assert.ok(longName.length <= 84, `长标题文件名需截断: ${longName.length}`);
  assert.ok(longName.endsWith('.mp4'));
});

test('低性能移动端降级分辨率策略：默认 1920×1080，窄屏或低核移动端 1280×720', () => {
  assert.deepEqual(m.defaultReplayVideoDimensions({ isCompactViewport: false, isMobileUserAgent: false }), { width: 1920, height: 1080 });
  assert.deepEqual(m.defaultReplayVideoDimensions({ isCompactViewport: true, isMobileUserAgent: true, hardwareConcurrency: 8 }), { width: 1280, height: 720 });
  assert.deepEqual(m.defaultReplayVideoDimensions({ isCompactViewport: false, isMobileUserAgent: true, hardwareConcurrency: 4 }), { width: 1280, height: 720 });
});

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(p));
    else if (/\.(ts|tsx|astro)$/.test(entry.name)) out.push(p);
  }
  return out;
}

test('UI 源码契约：彻底移除导入/导出 JSON 按钮入口与文案，仅保留保存到云端与导出视频（MP4）并保留持久化', () => {
  const app = fs.readFileSync(path.join(root, 'src/components/TacticsApp.tsx'), 'utf8');
  assert.match(app, /保存与导出/);
  assert.match(app, /导出视频（MP4）/);
  assert.match(app, /保存到云端/);
  assert.match(app, /我的云端演示/);
  assert.match(app, /已导出 \$\{result\.fileName\}/, '成功提示必须精确为「已导出 xxx.mp4」');
  assert.match(app, /cancel-export-button/, '必须提供取消按钮入口');

  assert.doesNotMatch(app, /导出 JSON|导入 JSON|保存与导入|fileInputRef|handleImportFile|\.tactics\.json/);
  assert.doesNotMatch(app, /type=["']file["']/, '页面不得保留任何文件导入 input 入口');
  assert.doesNotMatch(app, /accept=["'][^"']*json/);

  // 内部持久化、撤销与云端兼容必须保留
  assert.match(app, /parseTacticScenarioJson/, '本机草稿恢复仍依赖 parseTacticScenarioJson');
  assert.match(app, /writeScenarioDraftToStorage/, '本机草稿自动保存必须保留');
  assert.match(app, /undoStack/, '撤销栈必须保留');
  assert.match(app, /createCloudTactic/, '云端保存必须保留');
  assert.match(app, /listCloudTactics/, '我的云端演示列表必须保留');
  assert.match(app, /handleLoadCloud/, '云端演示载入必须保留');

  // 全站 src 内不得残留「导出 JSON」「导入 JSON」文案
  for (const file of walkFiles(path.join(root, 'src'))) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /导出 JSON|导入 JSON/, `${file} 不应残留 JSON 导入导出文案`);
  }

  // 画布离线渲染控制器已接入
  const canvasSrc = fs.readFileSync(path.join(root, 'src/components/TacticsCanvas.tsx'), 'utf8');
  assert.match(canvasSrc, /startOfflineReplayRender/);
  assert.match(canvasSrc, /WebGLRenderTarget/);
  assert.match(canvasSrc, /readRenderTargetPixels/);
  assert.match(canvasSrc, /collectOverlay\(pathsGroup\)/);
  assert.match(canvasSrc, /collectOverlay\(facingGizmo\.group\)/);
  assert.match(canvasSrc, /collectOverlay\(diveGizmo\.group\)/);
  assert.match(canvasSrc, /collectOverlay\(flightArcGizmo\.group\)/);

  // 防丢帧与高性能硬契约：严禁配置 'realtime'（允许硬编跳帧），必须有帧数完整性严格校验、软编兜底重试与零延迟宏任务让出
  const exportLibSrc = fs.readFileSync(path.join(root, 'src/lib/replay-export.ts'), 'utf8');
  assert.doesNotMatch(exportLibSrc, /latencyMode:\s*['"]realtime['"]/);
  assert.match(exportLibSrc, /FrameCountMismatchError/);
  assert.match(exportLibSrc, /samples\.length !== frameCount/);
  assert.match(exportLibSrc, /new MessageChannel\(\)/);
});

test('领域兼容：旧 schemaVersion=1 场景仍可由内部草稿/云端序列化解析恢复，解析函数保留但不挂 UI', () => {
  const legacy = {
    schemaVersion: 1,
    title: '旧版战术演示',
    note: '兼容测试',
    mode: '11',
    duration: 8,
    actors: [
      { id: 'p-1', kind: 'player', team: 'attack', number: 7, waypoints: [{ t: 0, x: -5, y: 0 }, { t: 8, x: 5, y: 0 }] },
      { id: 'gk-1', kind: 'player', team: 'defense', number: 1, waypoints: [{ t: 0, x: 20, y: 0 }] },
      { id: 'b-1', kind: 'ball', team: 'ball', number: 0, waypoints: [{ t: 0, x: -5, y: 1 }, { t: 8, x: 8, y: 2 }] },
    ],
  };
  const draftStorage = new Map();
  const storageMock = {
    setItem(k, v) { draftStorage.set(k, v); },
    getItem(k) { return draftStorage.get(k) ?? null; },
  };
  m.writeScenarioDraftToStorage(storageMock, m.TACTIC_DRAFT_STORAGE_KEY, legacy);
  const restored = m.parseTacticScenarioJson(draftStorage.get(m.TACTIC_DRAFT_STORAGE_KEY));
  assert.equal(restored.title, '旧版战术演示');
  assert.equal(restored.actors.length, 3);
  const restoredGk = restored.actors.find((a) => a.id === 'gk-1' || a.number === 1);
  assert.equal(restoredGk.isGoalkeeper, false, '旧场景缺省非守门员兼容规则不变');

  const glossary = fs.readFileSync(path.join(root, 'GLOSSARY.md'), 'utf8');
  for (const term of ['场景（战术数据）', '云端保存', '演示视频导出', '回放', '镜头视角', '本机草稿', '账户登录（登录态）', '受保护操作', '账户门槛（登录门槛）', '登录门槛弹窗']) {
    assert.ok(glossary.includes(`**${term}**:`), `GLOSSARY 应包含术语 ${term}`);
  }
  const adrPath = path.join(root, 'docs/adr/0007-mp4-video-export-without-json-file-transfer.md');
  assert.ok(fs.existsSync(adrPath), 'ADR 0007 必须存在');
  const adr = fs.readFileSync(adrPath, 'utf8');
  assert.match(adr, /WebCodecs/);
  assert.match(adr, /MediaRecorder/);
  assert.match(adr, /faststart|moov/);
  assert.match(adr, /账户登录|登录态/, 'ADR 0007 必须记录账户登录权限决策');
});

test('账户门槛与登录门槛弹窗：页面无常驻登录入口；未登录点击受保护操作只弹模态框且零副作用', () => {
  // 1) 守卫真值表：仅已登录布尔 true 放行
  assert.equal(m.isAccountProtectedActionAllowed(true), true);
  assert.equal(m.isAccountProtectedActionAllowed(false), false);

  // 2) 登录与注册跳转地址常量：带 next 返回 /tactics，「去注册」直达注册模式
  assert.ok(m.ACCOUNT_GATE_LOGIN_HREF.startsWith('/login?'));
  assert.ok(m.ACCOUNT_GATE_LOGIN_HREF.includes('next=%2Ftactics%3Fno_intro%3D1'));
  assert.ok(!m.ACCOUNT_GATE_LOGIN_HREF.includes('mode=register'));
  assert.ok(m.ACCOUNT_GATE_REGISTER_HREF.startsWith('/login?'));
  assert.ok(m.ACCOUNT_GATE_REGISTER_HREF.includes('mode=register'));
  assert.ok(m.ACCOUNT_GATE_REGISTER_HREF.includes('next=%2Ftactics%3Fno_intro%3D1'));

  // 3) 弹窗文案可读且明确说明登录后需用户再次点击（不自动执行保存或导出）
  for (const action of ['cloud-save', 'mp4-export']) {
    const copy = m.accountGateDialogCopy(action);
    assert.ok(copy.title.length >= 4 && copy.description.length >= 20);
    assert.match(copy.description, /需先登录账户/);
    assert.match(copy.description, /再次点击/);
  }
  assert.match(m.accountGateDialogCopy('cloud-save').title, /保存到云端/);
  assert.match(m.accountGateDialogCopy('mp4-export').title, /导出/);

  // 4) tactics 主文件硬契约：保存与导出卡片内无任何 <a> 链接、无常驻登录按钮/内联条、无顶部通知引导
  const app = fs.readFileSync(path.join(root, 'src/components/TacticsApp.tsx'), 'utf8');
  const secStart = app.indexOf('data-testid="save-export-section"');
  const secEnd = app.indexOf('</section>', secStart);
  const sectionJsx = app.slice(secStart, secEnd);
  assert.doesNotMatch(sectionJsx, /<a\s|<a>/, '保存与导出卡片内不得有任何 <a> 链接（含常驻登录链接）');
  assert.doesNotMatch(app, /\/login|card-login-link|auth-required-prompt|auth-required-login-link|describeAccountProtectedInlineHint|describeAccountProtectedLoginRequired/);
  assert.match(app, /保存到云端或导出 MP4 需先登录账户/, '卡片说明保留一句中性纯文本权限说明');
  assert.doesNotMatch(app, /无需登录|也可直接导出|未登录也可[^。]*导出/);

  const sliceFn = (name, nextName) => {
    const start = app.indexOf(`const ${name} = async () => {`);
    const end = app.indexOf(nextName, start + 10);
    assert.ok(start >= 0 && end > start, `无法定位函数 ${name}`);
    return app.slice(start, end);
  };
  const saveBody = sliceFn('handleSaveCloud', 'const handleLoadCloud');
  const saveGuardPos = saveBody.indexOf('isAccountProtectedActionAllowed(');
  assert.ok(saveGuardPos > 0);
  assert.ok(saveBody.indexOf('createCloudTactic(') > saveGuardPos && saveBody.indexOf('updateCloudTactic(') > saveGuardPos);
  assert.ok(saveBody.indexOf('setCloudBusy(true)') > saveGuardPos, '未登录守卫必须先于进入“保存中”状态');
  const saveBranch = saveBody.slice(saveGuardPos, saveBody.indexOf('setCloudBusy(true)'));
  assert.match(saveBranch, /setAuthGateAction\('cloud-save'\)/);
  assert.match(saveBranch, /return;/);
  assert.doesNotMatch(saveBranch, /showNotice|writeScenarioDraftToStorage|setCurrentTime|setPlaying/, '未登录触发弹窗不得发顶部通知或改变播放/草稿');

  const expBody = sliceFn('handleExportVideo', 'const handleCancelExport');
  const expGuardPos = expBody.indexOf('isAccountProtectedActionAllowed(');
  assert.ok(expGuardPos > 0);
  assert.ok(expBody.indexOf('startOfflineReplayRender(') > expGuardPos && expBody.indexOf('exportReplayMp4(') > expGuardPos);
  const expBranch = expBody.slice(expGuardPos, expBody.indexOf('const controller = offlineReplayRef.current'));
  assert.match(expBranch, /setAuthGateAction\('mp4-export'\)/);
  assert.match(expBranch, /return;/);
  assert.doesNotMatch(expBranch, /showNotice|setCurrentTime|setPlaying/, '未登录点导出只弹窗，不发通知或改变播放状态');

  // 跨标签登录后门槛解除、收起弹窗但不自动执行；弹窗挂载于 save-export-section
  assert.match(app, /if \(user\) setAuthGateAction\(null\)/);
  assert.match(app, /<AccountGateDialog/);
  assert.match(app, /syncDraftBeforeAuthNavigation/);

  // 5) AccountGateDialog 组件无障碍与唯一入口契约
  const dlg = fs.readFileSync(path.join(root, 'src/components/AccountGateDialog.tsx'), 'utf8');
  assert.match(dlg, /role="dialog"/);
  assert.match(dlg, /aria-modal="true"/);
  assert.match(dlg, /aria-labelledby=/);
  assert.match(dlg, /aria-describedby=/);
  assert.match(dlg, /useDialogFocus\(open, dialogRef, loginLinkRef, onClose, returnFocusRef\)/, '必须复用焦点进入/限制/Esc/归还 hook 并传入 returnFocusRef');
  assert.match(dlg, /style\.overflow = 'hidden'/, '必须有背景滚动锁定');
  assert.match(dlg, /去登录/);
  assert.match(dlg, /去注册/);
  assert.doesNotMatch(dlg, /gate-cancel-button|>取消</, '弹窗内不得保留重复的「取消」按钮，只保留右上角 X 关闭');
  assert.match(dlg, /ACCOUNT_GATE_LOGIN_HREF/);
  assert.match(dlg, /ACCOUNT_GATE_REGISTER_HREF/);
  assert.ok((dlg.match(/min-h-\[44px\]/g) || []).length >= 2, '去登录、去注册链接按钮均需至少 44px 高');
  assert.match(dlg, /h-11 w-11/, '右上角关闭按钮 X 触控尺寸需为 44×44px（h-11 w-11）');
  assert.doesNotMatch(dlg, /localStorage\.setItem|sessionStorage\.setItem|exportReplayMp4|createCloudTactic/, '弹窗内不得写自动执行标记或直接发起导出/云端写入');

  // 6) 领域文档契约
  const glossary = fs.readFileSync(path.join(root, 'GLOSSARY.md'), 'utf8');
  assert.ok(glossary.includes('**受保护操作**:'));
  assert.ok(glossary.includes('**账户门槛（登录门槛）**:'));
  assert.ok(glossary.includes('**登录门槛弹窗**:'));
  const adr = fs.readFileSync(path.join(root, 'docs/adr/0007-mp4-video-export-without-json-file-transfer.md'), 'utf8');
  assert.match(adr, /登录门槛弹窗/);
  assert.match(adr, /AccountGateDialog/);
  assert.match(adr, /不自动执行/);
});

test('回归：AVCC 首 NAL 长度在 256/300/511（前3字节为 00 00 01）时绝不误判为 Annex-B，且 SPS 去重', () => {
  // 模拟真实事故：P 帧 slice 压缩后长度恰为 256..511 字节，其 AVCC 4 字节长度前缀为 00 00 01 xx
  for (const targetLen of [256, 300, 411, 511]) {
    const nalu = new Uint8Array(targetLen);
    nalu[0] = 0x41; // 非关键 slice NAL type 1
    nalu[1] = 0x9a; // 原事故里误判后被当成 NAL 头的字节
    for (let k = 2; k < targetLen; k++) nalu[k] = (k * 7) & 0xff;
    const sampleData = new Uint8Array(4 + targetLen);
    new DataView(sampleData.buffer).setUint32(0, targetLen, false);
    sampleData.set(nalu, 4);
    const mp4 = m.buildMp4Faststart({
      samples: [{ data: sampleData, timestampUs: 0, durationUs: 33333, isKey: false }],
      width: 1920, height: 1080, fps: 30, avcCDescription: makeValidAvcCPayload(),
    });
    const mdia = findBox(mp4, readBoxes(mp4)[1].bodyStart, readBoxes(mp4)[1].end, ['trak', 'mdia']);
    const stco = findBox(mp4, mdia.bodyStart, mdia.end, ['minf', 'stbl', 'stco']);
    const stsz = findBox(mp4, mdia.bodyStart, mdia.end, ['minf', 'stbl', 'stsz']);
    const dv = new DataView(mp4.buffer, mp4.byteOffset, mp4.byteLength);
    const off = dv.getUint32(stco.bodyStart + 8, false);
    const sz = dv.getUint32(stsz.bodyStart + 12, false);
    assert.equal(sz, 4 + targetLen, `长度 ${targetLen} 的 AVCC 样本长度必须保持原样`);
    assert.deepEqual(Array.from(mp4.subarray(off, off + sz)), Array.from(sampleData), `长度 ${targetLen} 的 AVCC 样本字节必须 100% 原样未切分`);
  }

  // Annex-B 两个关键帧重复携带相同 SPS/PPS：avcC 中去重只保留 1 份，sample 内无 SPS/PPS 重复
  const sps = new Uint8Array([0x67, 0x64, 0x00, 0x28, 0xac, 0x56]);
  const pps = new Uint8Array([0x68, 0xee, 0x3c, 0xb0]);
  const makeKf = () => {
    const parts = [...[0,0,0,1], ...sps, ...[0,0,0,1], ...pps, ...[0,0,0,1], 0x65, 0x12, 0x34];
    return new Uint8Array(parts);
  };
  const mp4b = m.buildMp4Faststart({
    samples: [
      { data: makeKf(), timestampUs: 0, durationUs: 33333, isKey: true },
      { data: makeKf(), timestampUs: 33333, durationUs: 33333, isKey: true },
    ],
    width: 640, height: 360, fps: 30,
  });
  let spsOccurrences = 0;
  const spsHex = Array.from(sps).join(',');
  for (let i = 0; i <= mp4b.length - sps.length; i++) {
    const sub = Array.from(mp4b.subarray(i, i + sps.length)).join(',');
    if (sub === spsHex) spsOccurrences += 1;
  }
  assert.equal(spsOccurrences, 1, '重复的 SPS 参数集在 avcC 与 sample 全文件中只应出现 1 次（去重且不混入 sample）');
});

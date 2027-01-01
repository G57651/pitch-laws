import type { TacticActionCue, TacticDiveSide } from './tactics';

/**
 * 烘焙动作片段元数据：与 player-athlete.glb 内 clips 一一对应。
 * contactU 是片段内部标准接触相位（0–1），运行时把用户 contactTime 精确映射到该相位。
 */
export const ACTION_CLIP_INFO: Record<string, { duration: number; contactU: number }> = {
  Slide_Left: { duration: 2.2, contactU: 0.42 },
  Slide_Right: { duration: 2.2, contactU: 0.42 },
  Header_Jump: { duration: 1.6, contactU: 0.44 },
  Header_Contest_Alt: { duration: 1.6, contactU: 0.44 },
  Dive_Left_High: { duration: 2.0, contactU: 0.42 },
  Dive_Left_Mid: { duration: 2.0, contactU: 0.42 },
  Dive_Left_Low: { duration: 2.0, contactU: 0.42 },
  Dive_Right_High: { duration: 2.0, contactU: 0.42 },
  Dive_Right_Mid: { duration: 2.0, contactU: 0.42 },
  Dive_Right_Low: { duration: 2.0, contactU: 0.42 },
};

const DIVE_HEIGHT_NAMES = { high: 'High', mid: 'Mid', low: 'Low' } as const;

export function actionClipNameFor(cue: TacticActionCue, sideOverride?: TacticDiveSide): string {
  if (cue.kind === 'slide-tackle') return cue.foot === 'left' ? 'Slide_Left' : 'Slide_Right';
  if (cue.kind === 'header-contest') return 'Header_Jump';
  const effectiveSide = sideOverride ?? cue.side;
  const side = effectiveSide === 'right' ? 'Right' : 'Left';
  const level = DIVE_HEIGHT_NAMES[cue.heightLevel ?? 'mid'];
  return `Dive_${side}_${level}`;
}

export function isCueParticipant(cue: TacticActionCue, actorId: string): boolean {
  return cue.actorId === actorId || cue.partnerId === actorId;
}

/**
 * 返回指定球员在某时刻所处的动作片段（规范化保证同一球员时间区间互不重叠）。
 * 若外部传入未规范化的重叠数据，按 startTime 最大者确定性选择而非随机叠加姿势。
 */
export function resolveActiveCueForPlayer(
  cues: TacticActionCue[] | undefined,
  actorId: string,
  time: number,
): TacticActionCue | null {
  if (!cues || cues.length === 0 || !Number.isFinite(time)) return null;
  let best: TacticActionCue | null = null;
  for (const cue of cues) {
    if (!isCueParticipant(cue, actorId)) continue;
    if (time < cue.startTime || time > cue.endTime) continue;
    if (!best || cue.startTime > best.startTime) best = cue;
  }
  return best;
}

function smoothstep01(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

export interface ActionPlaybackSample {
  cueId: string;
  kind: TacticActionCue['kind'];
  clipName: string;
  /** 在烘焙片段上的采样秒数（本地确定性纯函数）。 */
  clipTime: number;
  /** 与跑动姿态的混合权重（0 完全跑动/站立，1 完全动作姿态）。 */
  weight: number;
  /** 用户时间轴上的动作进度（0 开始，1 结束）。 */
  progress: number;
  phase: 'prep' | 'contact' | 'recover';
  isHeaderToucher: boolean;
}

/**
 * 计算动作本地播放采样：开始时间/接触时刻/结束时间映射到片段相位（接触时刻精确落在接触锚点），
 * 进出场使用平滑包络权重（startTime 与 endTime 边界权重严格为 0），不读取历史帧状态。
 */
export function actionPlaybackForParticipant(
  cue: TacticActionCue,
  participantId: string,
  time: number,
  diveSideOverride?: TacticDiveSide,
): ActionPlaybackSample | null {
  if (!isCueParticipant(cue, participantId)) return null;
  const touchId = cue.headerTouchId || cue.actorId;
  const isHeaderToucher = cue.kind !== 'header-contest' || participantId === touchId;
  // 指定触球者用 Header_Jump（背弓后前屈鞭打），非指定争顶搭档用独立的 Header_Contest_Alt（护架防守、反向髋肩），
  // 不再只是同一根骨骼片段的镜像时间平移，杜绝两人像同步开合跳。
  const clipName = cue.kind === 'header-contest' && !isHeaderToucher ? 'Header_Contest_Alt' : actionClipNameFor(cue, diveSideOverride);
  const info = ACTION_CLIP_INFO[clipName];
  if (!info) return null;
  const span = cue.endTime - cue.startTime;
  if (!(span > 0)) return null;
  const elapsed = Math.max(0, Math.min(span, time - cue.startTime));
  const preDur = cue.contactTime - cue.startTime;
  const postDur = cue.endTime - cue.contactTime;

  // 非主触球者锚点略提前（contactU - 0.05），在全局 contactTime 时与触球者呈对抗中的不同节奏，稍后越过自身峰值。
  const anchorU = isHeaderToucher
    ? info.contactU
    : Math.max(0.2, info.contactU - 0.05);

  let phase01 = 0;
  if (preDur <= 0 || postDur <= 0) {
    phase01 = elapsed / span;
  } else if (elapsed <= preDur) {
    phase01 = anchorU * (elapsed / preDur);
  } else {
    phase01 = anchorU + (1 - anchorU) * ((elapsed - preDur) / postDur);
  }
  phase01 = Math.max(0, Math.min(1, phase01));

  const fadeIn = Math.min(0.46, Math.max(0.04, preDur * 0.58));
  const fadeOut = Math.min(0.7, Math.max(0.04, postDur * 0.48));
  const wIn = smoothstep01(elapsed / fadeIn);
  const wOut = 1 - smoothstep01((elapsed - (span - fadeOut)) / fadeOut);
  const weight = wIn * wOut;

  const progress = elapsed / span;
  const phase: 'prep' | 'contact' | 'recover' =
    time < cue.contactTime - span * 0.08 ? 'prep' : time > cue.contactTime + span * 0.08 ? 'recover' : 'contact';

  return {
    cueId: cue.id,
    kind: cue.kind,
    clipName,
    clipTime: phase01 * info.duration,
    weight: Math.max(0, Math.min(1, weight)),
    progress,
    phase,
    isHeaderToucher,
  };
}

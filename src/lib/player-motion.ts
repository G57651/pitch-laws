import { actorPointAt, type TacticActor } from './tactics';

const SAMPLE_HALF_WINDOW = 0.08;
const BLEND_SPEED_HALF_WINDOW = 0.32;
const HEADING_HALF_WINDOW = 0.3;
const TAU = Math.PI * 2;
const BODY_HEIGHT_M = 1.79;
/** 所有球员在沙盘上的真实人体身高（物理米），不随 tokenScale 放大。 */
export const PHYSICAL_PLAYER_HEIGHT_M = 1.86;

function wrapAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function wrap01(value: number): number {
  return ((value % 1) + 1) % 1;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * 已烘焙进 player-athlete.glb 的 UAL 片段步态锚点（本地归一化相位）。
 * g=0 对齐左脚触地，g=0.5 对齐右脚触地；由实测踝/趾贴地区间得出。
 */
export const LOCOMOTION_ANCHORS = {
  walk: { leftTouchdown: 0.95, relativeRightTouchdown: 0.5, stanceDuration: 0.62 },
  jog: { leftTouchdown: 0.008, relativeRightTouchdown: 0.502, stanceDuration: 0.19 },
  sprint: { leftTouchdown: 0.988, relativeRightTouchdown: 0.498, stanceDuration: 0.17 },
} as const;

/**
 * 各片段在原生播放速率下、一个左右完整周期对应的地面距离（模型米）。
 * 用于按目标步长缩放摆动相/支撑相髋部前后摆幅，避免慢速时变成慢动作、支撑脚高速后扫。
 */
export const LOCOMOTION_NATIVE_STRIDE = {
  walk: 1.05,
  jog: 4.7,
  sprint: 3.85,
} as const;

export interface LocomotionWeights {
  idle: number;
  walk: number;
  jog: number;
  sprint: number;
}

export interface GaitPhaseAnchor {
  leftTouchdown: number;
  relativeRightTouchdown: number;
  stanceDuration: number;
}

export function actorMotionSpeed(actor: TacticActor, time: number): number {
  const firstTime = actor.waypoints[0]?.t ?? 0;
  const lastTime = actor.waypoints[actor.waypoints.length - 1]?.t ?? 0;
  const fromTime = Math.max(firstTime, time - SAMPLE_HALF_WINDOW);
  const toTime = Math.min(lastTime, time + SAMPLE_HALF_WINDOW);
  if (toTime - fromTime <= 0.001) return 0;
  const from = actorPointAt(actor, fromTime);
  const to = actorPointAt(actor, toTime);
  if (!from || !to) return 0;
  return Math.hypot(to.x - from.x, to.y - from.y) / (toTime - fromTime);
}

export function actorLocomotionSpeed(actor: TacticActor, time: number): number {
  const firstTime = actor.waypoints[0]?.t ?? 0;
  const lastTime = actor.waypoints[actor.waypoints.length - 1]?.t ?? 0;
  const fromTime = Math.max(firstTime, time - BLEND_SPEED_HALF_WINDOW);
  const toTime = Math.min(lastTime, time + BLEND_SPEED_HALF_WINDOW);
  if (toTime - fromTime <= 0.001) return 0;
  const from = actorPointAt(actor, fromTime);
  const to = actorPointAt(actor, toTime);
  if (!from || !to) return 0;
  return Math.hypot(to.x - from.x, to.y - from.y) / (toTime - fromTime);
}

export function runBlendForSpeed(speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0.15) return 0;
  if (speed >= 0.9) return 1;
  const t = (speed - 0.15) / 0.75;
  return t * t * (3 - 2 * t);
}

/** 模型米 → 场景物理米的比例（与 createPlayerModel 的真实身高缩放一致）；tokenScale 参数仅保留兼容签名。 */
export function unitScaleForTokenScale(_tokenScale = 1): number {
  void _tokenScale;
  return PHYSICAL_PLAYER_HEIGHT_M / BODY_HEIGHT_M;
}

export function bodySpeedForSpeed(speed: number, tokenScale = 1): number {
  if (!Number.isFinite(speed) || speed <= 0) return 0;
  return speed / unitScaleForTokenScale(tokenScale);
}

/**
 * 站立 / 步行 / 慢跑 / 冲刺四类片段的平滑归一化权重，输入为场景速度。
 * 人体自然走跑转换发生在约 1.8–2.5 m/s（身体尺度）附近，避免低速硬套快跑。
 */
export function locomotionWeightsForSpeed(speed: number, tokenScale = 1): LocomotionWeights {
  const bodySpeed = bodySpeedForSpeed(speed, tokenScale);
  if (bodySpeed <= 0.06) return { idle: 1, walk: 0, jog: 0, sprint: 0 };
  if (bodySpeed < 1.05) {
    const t = smoothstep(0.06, 1.05, bodySpeed);
    return { idle: 1 - t, walk: t, jog: 0, sprint: 0 };
  }
  if (bodySpeed < 1.45) return { idle: 0, walk: 1, jog: 0, sprint: 0 };
  if (bodySpeed < 2.65) {
    const t = smoothstep(1.45, 2.65, bodySpeed);
    return { idle: 0, walk: 1 - t, jog: t, sprint: 0 };
  }
  if (bodySpeed < 3.3) return { idle: 0, walk: 0, jog: 1, sprint: 0 };
  if (bodySpeed < 4.6) {
    const t = smoothstep(3.3, 4.6, bodySpeed);
    return { idle: 0, walk: 0, jog: 1 - t, sprint: t };
  }
  return { idle: 0, walk: 0, jog: 0, sprint: 1 };
}

/** 身体尺度下的自然步频（完整左右周期 / 秒），随速度平滑增长并限制上限，支撑脚滑动另行由步长缩放控制。 */
export function gaitCycleFrequencyForBodySpeed(bodySpeed: number): number {
  if (!Number.isFinite(bodySpeed) || bodySpeed <= 0.01) return 0;
  return Math.min(1.6, 0.62 + 0.25 * Math.max(0, bodySpeed));
}

/** 模型尺度下每个完整步态周期对应的地面距离（米），随速度增加而增大。 */
export function strideLengthModelForBodySpeed(bodySpeed: number): number {
  const freq = gaitCycleFrequencyForBodySpeed(bodySpeed);
  if (freq <= 0) return 0.85;
  return Math.max(0.85, bodySpeed / freq);
}

/** 一个完整左右步循环的地面距离（场景米），供距离积分相位使用。 */
export function strideLengthForSpeed(speed: number, tokenScale = 1): number {
  const unitScale = unitScaleForTokenScale(tokenScale);
  return strideLengthModelForBodySpeed(bodySpeedForSpeed(speed, tokenScale)) * unitScale;
}

/** 髋部前后摆动幅度缩放系数：在保持自然步频的同时让支撑脚后移速度与场地移动速度一致。 */
export function strideScaleForBodySpeed(bodySpeed: number, nativeCycleLength: number): number {
  const targetCycle = strideLengthModelForBodySpeed(Math.max(0.2, bodySpeed));
  const raw = targetCycle / Math.max(0.5, nativeCycleLength);
  return Math.min(1.35, Math.max(0.22, raw));
}

/**
 * 以左右触地事件为锚点，把全局相位 g∈[0,1) 单调映射到某片段的本地相位 [0,1)。
 * 分段线性且不交叉，跨步行/慢跑/冲刺混合时左右脚触地同步，且不会在单支撑顺序变化处折叠。
 */
export function mapGaitPhaseToClip(g01: number, anchor: GaitPhaseAnchor): number {
  const g = wrap01(g01);
  const r = Math.min(0.75, Math.max(0.25, anchor.relativeRightTouchdown));
  if (g < 0.5) {
    return wrap01(anchor.leftTouchdown + r * (g / 0.5));
  }
  return wrap01(anchor.leftTouchdown + r + (1 - r) * ((g - 0.5) / 0.5));
}

function stanceWindowWeight(phaseSinceTouchdown: number, duration: number): number {
  const u = wrap01(phaseSinceTouchdown);
  const edge = Math.min(0.025, duration * 0.2);
  if (u > duration + edge) return 0;
  const enter = smoothstep(0, edge, u);
  const exit = 1 - smoothstep(duration - edge, duration + edge * 0.5, u);
  return enter * exit;
}

/**
 * 在全局步态相位 g∈[0,1) 与当前速度权重下，左脚和右脚各自的支撑相强度（0–1）。
 * 直接由各片段触地/离地事件区间加权合成：走路包含左右重叠双支撑，跑步呈交替单支撑与腾空相。
 */
export function footStanceWeightsForPhase(
  g01: number,
  weights: Pick<LocomotionWeights, 'walk' | 'jog' | 'sprint'>,
): { left: number; right: number } {
  const movingSum = weights.walk + weights.jog + weights.sprint;
  if (movingSum <= 1e-6) return { left: 0, right: 0 };
  let left = 0;
  let right = 0;
  const entries = [
    [LOCOMOTION_ANCHORS.walk, weights.walk],
    [LOCOMOTION_ANCHORS.jog, weights.jog],
    [LOCOMOTION_ANCHORS.sprint, weights.sprint],
  ] as const;
  for (const [anchor, weight] of entries) {
    if (weight <= 1e-6) continue;
    const localU = mapGaitPhaseToClip(g01, anchor);
    const rel = wrap01(localU - anchor.leftTouchdown);
    const leftW = stanceWindowWeight(rel, anchor.stanceDuration);
    const rightW = stanceWindowWeight(wrap01(rel - anchor.relativeRightTouchdown), anchor.stanceDuration);
    left += (weight * leftW) / movingSum;
    right += (weight * rightW) / movingSum;
  }
  return { left, right };
}

/**
 * 距离积分步态相位（弧度，2π = 一个完整左右周期）。
 * 只取决于轨迹与时间点，暂停、拖动时间轴或改变播放倍率都不会跳相或空转。
 */
export function actorStridePhase(actor: TacticActor, time: number, tokenScale = 1): number {
  const waypoints = actor.waypoints;
  if (waypoints.length < 2) return 0;
  const firstTime = waypoints[0].t;
  const targetTime = Math.min(waypoints[waypoints.length - 1].t, Math.max(firstTime, time));
  if (targetTime <= firstTime) return 0;
  let cycles = 0;
  for (let index = 0; index < waypoints.length - 1; index += 1) {
    const from = waypoints[index];
    const to = waypoints[index + 1];
    if (to.t <= from.t || from.t >= targetTime) continue;
    const endTime = Math.min(to.t, targetTime);
    if (endTime <= from.t) continue;
    const segmentLength = Math.hypot(to.x - from.x, to.y - from.y);
    if (segmentLength <= 1e-7) continue;
    const overlapRatio = (endTime - from.t) / (to.t - from.t);
    const distance = segmentLength * overlapRatio;
    const segmentSpeed = segmentLength / (to.t - from.t);
    cycles += distance / strideLengthForSpeed(segmentSpeed, tokenScale);
  }
  return cycles * TAU;
}

export function actorGaitPhase(actor: TacticActor, time: number, tokenScale = 1): number {
  let hash = 0;
  const seed = `${actor.id}:${actor.number}`;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  const offset = ((hash % 1000) / 1000) * TAU;
  return (actorStridePhase(actor, time, tokenScale) + offset) % TAU;
}

/**
 * 平滑航向角：对前后一小段位移向量求方向，拐角处自然过渡；纯函数不依赖帧率。
 */
export function actorHeadingAt(actor: TacticActor, time: number, fallback = 0): number {
  const firstTime = actor.waypoints[0]?.t ?? 0;
  const lastTime = actor.waypoints[actor.waypoints.length - 1]?.t ?? 0;
  const from = actorPointAt(actor, Math.max(firstTime, time - HEADING_HALF_WINDOW));
  const to = actorPointAt(actor, Math.min(lastTime, time + HEADING_HALF_WINDOW));
  if (from && to) {
    const dx = to.x - from.x;
    const dz = to.y - from.y;
    if (dx * dx + dz * dz > 1e-6) return Math.atan2(dx, dz);
  }
  for (let index = 0; index < actor.waypoints.length - 1; index += 1) {
    const a = actor.waypoints[index];
    const b = actor.waypoints[index + 1];
    const dx = b.x - a.x;
    const dz = b.y - a.y;
    if (dx * dx + dz * dz > 1e-6) return Math.atan2(dx, dz);
  }
  return fallback;
}

export function actorTurnRate(actor: TacticActor, time: number): number {
  const firstTime = actor.waypoints[0]?.t ?? 0;
  const lastTime = actor.waypoints[actor.waypoints.length - 1]?.t ?? 0;
  const fromTime = Math.max(firstTime, time - 0.22);
  const toTime = Math.min(lastTime, time + 0.22);
  if (toTime - fromTime <= 0.02) return 0;
  const fromHeading = actorHeadingAt(actor, fromTime);
  const toHeading = actorHeadingAt(actor, toTime);
  const moveWeight = 1 - locomotionWeightsForSpeed(actorLocomotionSpeed(actor, time)).idle;
  if (moveWeight <= 0.01) return 0;
  return (wrapAngle(toHeading - fromHeading) / (toTime - fromTime)) * moveWeight;
}

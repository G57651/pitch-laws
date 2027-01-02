import { actorBodyFacingAt, actorHeadingAt, actorPointAt, type TacticActor } from './tactics';

const SAMPLE_HALF_WINDOW = 0.08;
const BLEND_SPEED_HALF_WINDOW = 0.32;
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
 * 已烘焙进 player-athlete.glb 的 100STYLE 真人动捕步态锚点（由烘焙后的目标骨架支撑前掌高度与后移速度离线实测）。
 * leftTouchdown 对齐左脚触地本地相位；rightTouchdown 约为半周期后；stanceDuration 为该片段实测支撑相占空比。
 */
export const LOCOMOTION_ANCHORS = {
  walk: { leftTouchdown: 0.05, relativeRightTouchdown: 0.525, stanceDuration: 0.65 },
  jog: { leftTouchdown: 0.25, relativeRightTouchdown: 0.5, stanceDuration: 0.42 },
  sprint: { leftTouchdown: 0.28, relativeRightTouchdown: 0.5, stanceDuration: 0.38 },
} as const;

/**
 * 实测动捕片段在原生播放速率下、一个完整左右周期对应的地面距离（模型米）：
 * 由目标骨架支撑前掌在支撑相内相对骨盆的平均后移速度乘以片段时长离线实测（walk≈0.81m/s、jog≈1.73m/s、sprint≈3.54m/s）。
 */
export const LOCOMOTION_NATIVE_STRIDE = {
  walk: 1.063,
  jog: 2.06,
  sprint: 2.28,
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

/** 平滑后的混合速度（±0.32s 窗口平均），只影响片段权重，不改变步态相位位置。 */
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
 * 站立 / 步行 / 慢跑 / 冲刺四类片段的平滑归一化权重，输入为场景速度（物理米/秒）。
 * 站立到走、走到慢跑、慢跑到快跑之间全部 smoothstep 连续过渡。
 */
export function locomotionWeightsForSpeed(speed: number, tokenScale = 1): LocomotionWeights {
  const bodySpeed = bodySpeedForSpeed(speed, tokenScale);
  if (bodySpeed <= 0.06) return { idle: 1, walk: 0, jog: 0, sprint: 0 };
  if (bodySpeed < 1.05) {
    const t = smoothstep(0.06, 1.05, bodySpeed);
    return { idle: 1 - t, walk: t, jog: 0, sprint: 0 };
  }
  if (bodySpeed < 1.15) return { idle: 0, walk: 1, jog: 0, sprint: 0 };
  if (bodySpeed < 3.2) {
    const t = smoothstep(1.15, 3.2, bodySpeed);
    return { idle: 0, walk: 1 - t, jog: t, sprint: 0 };
  }
  if (bodySpeed < 3.45) return { idle: 0, walk: 0, jog: 1, sprint: 0 };
  if (bodySpeed < 4.7) {
    const t = smoothstep(3.45, 4.7, bodySpeed);
    return { idle: 0, walk: 0, jog: 1 - t, sprint: t };
  }
  return { idle: 0, walk: 0, jog: 0, sprint: 1 };
}

/**
 * 模型尺度下每个完整步态周期对应的地面距离（模型米），随速度单调不减且平滑。
 * 仅用于计算片段播放相位速率（时间拉伸）以匹配支撑脚后移速度，绝不缩放骨骼摆幅。
 */
export function strideLengthModelForBodySpeed(bodySpeed: number): number {
  if (!Number.isFinite(bodySpeed) || bodySpeed <= 0.01) return LOCOMOTION_NATIVE_STRIDE.walk;
  const w = locomotionWeightsForSpeed(bodySpeed * (PHYSICAL_PLAYER_HEIGHT_M / BODY_HEIGHT_M), 1);
  const moveW = Math.max(1e-6, w.walk + w.jog + w.sprint);
  const tBlend = smoothstep(1.35, 3.3, bodySpeed);
  const walkBase = LOCOMOTION_NATIVE_STRIDE.walk;
  const runBlend = (w.jog * LOCOMOTION_NATIVE_STRIDE.jog + w.sprint * LOCOMOTION_NATIVE_STRIDE.sprint) / moveW;
  const base = w.idle > 0.5 ? walkBase : (w.walk * walkBase + (w.jog + w.sprint) * runBlend) / moveW;
  return base * (1 - tBlend) + runBlend * tBlend;
}

/** 一个完整左右步循环的地面距离（场景物理米），供距离积分相位使用。 */
export function strideLengthForSpeed(speed: number, tokenScale = 1): number {
  const unitScale = unitScaleForTokenScale(tokenScale);
  return strideLengthModelForBodySpeed(bodySpeedForSpeed(speed, tokenScale)) * unitScale;
}

/** 身体尺度下的自然周期频率（完整左右周期 / 秒），由身体速度除以当前周期步长得到，随速度单调平滑增长。 */
export function gaitCycleFrequencyForBodySpeed(bodySpeed: number): number {
  if (!Number.isFinite(bodySpeed) || bodySpeed <= 0.01) return 0;
  return bodySpeed / Math.max(0.5, strideLengthModelForBodySpeed(bodySpeed));
}

/** 保留兼容签名：纯动捕模式不再缩放髋部摆幅，恒返回 1。 */
export function strideScaleForBodySpeed(): number {
  return 1;
}

/**
 * 以左右触地事件为锚点，把全局相位 g∈[0,1) 单调映射到某片段的本地相位 [0,1)。
 * relativeRightTouchdown = 0.5 时等价于 wrap01(g + leftTouchdown)，半周期内斜率恒为 1。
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
 * 仅作为领域相位分析/测试模型使用，不再用于抬升或缩放骨盆。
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
 * 距离驱动步态相位（弧度，2π = 一个完整左右周期）。
 * 分段精确积分（段内速度恒定、频率为该速度下的纯动捕周期频率），纯时间函数与查询顺序无关；
 * 静止段步频为 0 相位不空转，暂停、拖动时间轴或变速回放均不会跳相。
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
    const segmentSpeed = segmentLength / (to.t - from.t);
    if (segmentSpeed <= 1e-6) continue;
    const freq = gaitCycleFrequencyForBodySpeed(bodySpeedForSpeed(segmentSpeed, tokenScale));
    cycles += (endTime - from.t) * freq;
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

export { actorHeadingAt, actorBodyFacingAt };

export function actorTurnRate(actor: TacticActor, time: number): number {
  const firstTime = actor.waypoints[0]?.t ?? 0;
  const lastTime = actor.waypoints[actor.waypoints.length - 1]?.t ?? 0;
  const fromTime = Math.max(firstTime, time - 0.22);
  const toTime = Math.min(lastTime, time + 0.22);
  if (toTime - fromTime <= 0.02) return 0;
  const fromHeading = actorHeadingAt(actor, fromTime);
  const toHeading = actorHeadingAt(actor, toTime);
  return wrapAngle(toHeading - fromHeading) / (toTime - fromTime);
}

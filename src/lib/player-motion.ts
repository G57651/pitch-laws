import { actorPointAt, type TacticActor } from './tactics';

const SAMPLE_HALF_WINDOW = 0.08;
const HEADING_HALF_WINDOW = 0.3;
const TAU = Math.PI * 2;

function wrapAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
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

export function runBlendForSpeed(speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0.15) return 0;
  if (speed >= 0.9) return 1;
  const t = (speed - 0.15) / 0.75;
  return t * t * (3 - 2 * t);
}

export function runCadenceForSpeed(speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0) return 0;
  return Math.min(2.2, 1.1 + speed * 0.16);
}

/**
 * 一个完整左右步循环的地面距离（场景米）。
 * 用身体比例归一化速度，使步幅随速度增加但不过度拉长，避免脚贴地滑移。
 */
export function strideLengthForSpeed(speed: number, tokenScale = 1): number {
  const bodyScale = Math.max(0.2, tokenScale * 1.09);
  const bodySpeed = Math.max(0, Number.isFinite(speed) ? speed : 0) / bodyScale;
  const strideInBodyHeights = Math.min(2.4, Math.max(1.05, 1.05 + 0.28 * bodySpeed));
  return strideInBodyHeights * bodyScale;
}

/**
 * 距离积分步态相位：沿轨迹累计走过的距离并除以当前段步幅，再换算为弧度。
 * 只取决于轨迹与时间点，因此暂停、拖动时间轴或改变播放倍率都不会跳相或空转。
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
  // 静止或端点位置重合时，寻找相邻非零位移段，让站立球员朝向合理方向。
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
  const speedFactor = runBlendForSpeed(actorMotionSpeed(actor, time));
  if (speedFactor <= 0.01) return 0;
  return (wrapAngle(toHeading - fromHeading) / (toTime - fromTime)) * speedFactor;
}

export interface GaitPoseParameters {
  blend: number;
  hipSwing: number;
  kneeSwing: number;
  armSwing: number;
  elbowBase: number;
  elbowSwing: number;
  torsoLean: number;
  pelvisYaw: number;
  shoulderYaw: number;
  bobAmplitude: number;
  turnLean: number;
}

/**
 * 由速度和距离积分相位推导步态参数；速度越大步幅、摆臂与身体前倾越大。
 */
export function gaitPoseForSpeed(speed: number, phase: number, tokenScale = 1, turnRate = 0): GaitPoseParameters {
  const blend = runBlendForSpeed(speed);
  const bodyScale = Math.max(0.2, tokenScale * 1.09);
  const bodySpeed = Math.max(0, Number.isFinite(speed) ? speed : 0) / bodyScale;
  const intensity = smoothstep(0.2, 3.2, bodySpeed);
  const bobWave = -Math.cos(2 * phase - 0.3);
  const baseBob = (0.024 + intensity * 0.016) * (0.35 + 0.65 * (bobWave + 1) * 0.5);
  return {
    blend,
    hipSwing: 0.46 + 0.34 * intensity,
    kneeSwing: 0.82 + 0.52 * intensity,
    armSwing: 0.44 + 0.28 * intensity,
    elbowBase: 1.22 - 0.08 * intensity,
    elbowSwing: 0.24 + 0.08 * intensity,
    torsoLean: 0.1 + 0.12 * intensity,
    pelvisYaw: 0.1 + 0.05 * intensity,
    shoulderYaw: 0.13 + 0.08 * intensity,
    bobAmplitude: baseBob,
    turnLean: Math.max(-0.14, Math.min(0.14, -turnRate * 0.055)),
  };
}

import * as THREE from 'three';
import { actorPointAt, waypointHeight, type TacticActor, type TacticPoint, type TacticWaypoint } from './tactics';

export const BALL_GROUND_Y = 0.018;
const UP = new THREE.Vector3(0, 1, 0);
/** 空中飞行自旋角速度相对同水平速度地面纯滚动角速度的倍率（明显可辨为空中球，不用贴地公式）。 */
export const AIR_SPIN_RADIUS_FACTOR = 1.75;

export interface BallRollState {
  point: TacticPoint;
  quaternion: THREE.Quaternion;
  traveledDistance: number;
  /** 球底距草皮的高度（场景米，0 为贴地滚动接触位）。 */
  height: number;
  /** 当前是否处于空中飞行段内部（不含端点地面接触本身）。 */
  airborne: boolean;
  /** 累计飞行段水平位移（米）。 */
  airTraveledDistance: number;
}

function effectiveArcHeight(from: TacticWaypoint, to: TacticWaypoint): number {
  const h0 = waypointHeight(from);
  const h1 = waypointHeight(to);
  const raw = Number(from.arcHeight);
  if (Number.isFinite(raw)) return Math.max(h0, h1, raw);
  return Math.max(h0, h1) + Math.max(1.5, Math.hypot(to.x - from.x, to.y - from.y) * 0.32);
}

/** 段内高度插值：地面段线性，飞行段为过两端与 u=0.5 弧顶高度的平滑抛物线（纯时间函数）。 */
export function ballHeightOnSegment(from: TacticWaypoint, to: TacticWaypoint, uRaw: number): number {
  const u = Math.max(0, Math.min(1, uRaw));
  const h0 = waypointHeight(from);
  const h1 = waypointHeight(to);
  if (!from.flight) return h0 + (h1 - h0) * u;
  const arc = effectiveArcHeight(from, to);
  const lift = arc - (h0 + h1) / 2;
  return h0 + (h1 - h0) * u + 4 * lift * u * (1 - u);
}

export interface BallSegmentSample {
  segmentIndex: number;
  from: TacticWaypoint;
  to: TacticWaypoint;
  /** 段内归一化进度 0–1。 */
  u: number;
  flight: boolean;
  height: number;
}

/** 查询当前时刻所在球路段与高度；越界时返回端点高度与 null 段内信息由调用方处理。 */
export function ballSegmentSampleAt(actor: TacticActor, time: number): BallSegmentSample | null {
  const wps = actor.waypoints;
  if (wps.length < 2) return null;
  const clampedTime = Math.min(wps[wps.length - 1].t, Math.max(wps[0].t, time));
  for (let index = 0; index < wps.length - 1; index += 1) {
    const from = wps[index];
    const to = wps[index + 1];
    if (clampedTime >= from.t && clampedTime <= to.t) {
      const span = to.t - from.t;
      const u = span > 1e-6 ? (clampedTime - from.t) / span : 0;
      return {
        segmentIndex: index,
        from,
        to,
        u: Math.max(0, Math.min(1, u)),
        flight: from.flight === true,
        height: ballHeightOnSegment(from, to, u),
      };
    }
  }
  return null;
}

export function ballHeightAtTime(actor: TacticActor, time: number): number {
  const wps = actor.waypoints;
  if (wps.length === 0) return 0;
  const seg = ballSegmentSampleAt(actor, time);
  if (seg) return seg.height;
  if (time <= wps[0].t) return waypointHeight(wps[0]);
  return waypointHeight(wps[wps.length - 1]);
}

/**
 * 确定性的球位置与朝向：
 * - 水平位置与 actorPointAt 线性插值一致；地面段继续使用真实无滑移纯滚动；
 * - 飞行段按水平位移给出方向一致的清晰空中旋转（旋转轴仍垂直于水平行进方向，转速与贴地公式区分）；
 * - 两类段的旋转增量统一按时间顺序前乘四元数，因此地面↔空中或飞行→落地的边界处朝向严格连续、无跳变；
 * - 所有计算只依赖查询时刻 t 与关键帧，不逐帧累加速度，暂停、变速、循环或乱序拖动结果完全一致。
 */
export function ballRollStateAt(actor: TacticActor, time: number, radius: number): BallRollState {
  const safeRadius = Math.max(0.001, radius);
  const waypoints = actor.waypoints;
  const point = actorPointAt(actor, time) ?? { x: 0, y: 0 };
  const quaternion = new THREE.Quaternion();
  let traveledDistance = 0;
  let airTraveledDistance = 0;
  if (waypoints.length < 2) {
    return { point, quaternion, traveledDistance, height: ballHeightAtTime(actor, time), airborne: false, airTraveledDistance };
  }

  const firstTime = waypoints[0].t;
  const lastTime = waypoints[waypoints.length - 1].t;
  const clampedTime = Math.min(lastTime, Math.max(firstTime, time));

  for (let index = 0; index < waypoints.length - 1; index += 1) {
    const from = waypoints[index];
    const to = waypoints[index + 1];
    if (to.t <= from.t || from.t >= clampedTime) continue;
    const endTime = Math.min(to.t, clampedTime);
    if (endTime <= from.t) continue;
    const overlapRatio = (endTime - from.t) / (to.t - from.t);
    const dx = to.x - from.x;
    const dz = to.y - from.y;
    const segmentDistance = Math.hypot(dx, dz) * overlapRatio;
    if (segmentDistance <= 1e-10) continue;
    const displacement = new THREE.Vector3((dx * overlapRatio) || 0, 0, (dz * overlapRatio) || 0);
    const axis = new THREE.Vector3().crossVectors(UP, displacement).normalize();
    if (axis.lengthSq() < 0.5) continue;
    const spinRadius = from.flight ? safeRadius * AIR_SPIN_RADIUS_FACTOR : safeRadius;
    const delta = new THREE.Quaternion().setFromAxisAngle(axis, segmentDistance / spinRadius);
    quaternion.premultiply(delta);
    if (from.flight) airTraveledDistance += segmentDistance;
    else traveledDistance += segmentDistance;
  }

  quaternion.normalize();
  const seg = ballSegmentSampleAt(actor, time);
  const height = ballHeightAtTime(actor, time);
  const airborne = Boolean(seg?.flight && seg.u > 0 && seg.u < 1) || height > 1e-4;
  return { point, quaternion, traveledDistance, height, airborne, airTraveledDistance };
}

export function updateBallRolling(
  actors: TacticActor[],
  groups: Map<string, THREE.Group>,
  time: number,
  visualRadius: number,
  skipActorId: string | null = null,
): void {
  for (const actor of actors) {
    if (actor.kind !== 'ball' || actor.id === skipActorId) continue;
    const group = groups.get(actor.id);
    const mesh = group?.userData.ballMesh as THREE.Mesh | undefined;
    if (!group || !mesh) continue;
    const state = ballRollStateAt(actor, time, visualRadius);
    const liftY = BALL_GROUND_Y + state.height;
    group.position.set(state.point.x, liftY, state.point.y);
    group.rotation.y = 0;
    mesh.position.y = visualRadius;
    mesh.quaternion.copy(state.quaternion);
    group.userData.traveledDistance = state.traveledDistance;
    group.userData.ballHeight = state.height;
    group.userData.ballAirborne = state.airborne;

    // 柔和地面投影：留在场地地面高度（抵消球的抬升），随高度增大而略微放大变淡。
    const shadow = group.userData.ballShadow as THREE.Mesh | undefined;
    if (shadow) {
      shadow.position.y = -(liftY) + 0.082;
      const scale = 1 + Math.min(14, state.height) * 0.085;
      shadow.scale.setScalar(scale);
      shadow.visible = true;
      const mat = shadow.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.42 / (1 + state.height * 0.11);
    }
    const dropLine = group.userData.ballDropLine as THREE.Line | undefined;
    if (dropLine) {
      const attr = dropLine.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(0, 0, -(liftY) + 0.086, 0);
      attr.setXYZ(1, 0, -visualRadius + 0.01, 0);
      attr.needsUpdate = true;
      dropLine.visible = state.height > 0.22;
    }
  }
}

/** 生成用于编辑预览的飞行段三维球心轨迹点（与实际球飞行中心路径完全一致）。 */
export function ballFlightArcPreviewPoints(
  actor: TacticActor,
  segmentIndex: number,
  visualRadius: number,
  steps = 28,
): THREE.Vector3[] {
  const wps = actor.waypoints;
  if (segmentIndex < 0 || segmentIndex >= wps.length - 1) return [];
  const from = wps[segmentIndex];
  const to = wps[segmentIndex + 1];
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps;
    const x = from.x + (to.x - from.x) * u;
    const z = from.y + (to.y - from.y) * u;
    const y = BALL_GROUND_Y + ballHeightOnSegment(from, to, u) + visualRadius;
    pts.push(new THREE.Vector3(x, y, z));
  }
  return pts;
}

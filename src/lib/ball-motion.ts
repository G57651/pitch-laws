import * as THREE from 'three';
import { actorPointAt, type TacticActor, type TacticPoint } from './tactics';

export const BALL_GROUND_Y = 0.018;
const UP = new THREE.Vector3(0, 1, 0);

export interface BallRollState {
  point: TacticPoint;
  quaternion: THREE.Quaternion;
  traveledDistance: number;
}

/**
 * 无滑移纯滚动的确定性姿态：
 * 将每一段位移 Δp=(dx,dz) 分解为绕世界旋转轴 axis=normalize(up×Δp) 的角位移 Δs/r，
 * 并按时间顺序前乘四元数。结果只与当前时间 t 有关，暂停、倒拖或倍率变化均一致。
 */
export function ballRollStateAt(actor: TacticActor, time: number, radius: number): BallRollState {
  const safeRadius = Math.max(0.001, radius);
  const waypoints = actor.waypoints;
  const point = actorPointAt(actor, time) ?? { x: 0, y: 0 };
  const quaternion = new THREE.Quaternion();
  let traveledDistance = 0;
  if (waypoints.length < 2) return { point, quaternion, traveledDistance };

  const firstTime = waypoints[0].t;
  const lastTime = waypoints[waypoints.length - 1].t;
  const clampedTime = Math.min(lastTime, Math.max(firstTime, time));

  for (let index = 0; index < waypoints.length - 1; index += 1) {
    const from = waypoints[index];
    const to = waypoints[index + 1];
    if (to.t <= from.t || from.t >= clampedTime) continue;
    const endTime = Math.min(to.t, clampedTime);
    if (endTime <= from.t) continue;
    const dx = to.x - from.x;
    const dz = to.y - from.y;
    const segmentLength = Math.hypot(dx, dz);
    if (segmentLength <= 1e-8) continue;
    const overlapRatio = (endTime - from.t) / (to.t - from.t);
    const segmentDistance = segmentLength * overlapRatio;
    // 局部 X 对应球场 x，局部 Z 对应球场 y（z 方向）。
    const displacement = new THREE.Vector3((dx * overlapRatio) || 0, 0, (dz * overlapRatio) || 0);
    const axis = new THREE.Vector3().crossVectors(UP, displacement).normalize();
    if (axis.lengthSq() < 0.5) continue;
    const delta = new THREE.Quaternion().setFromAxisAngle(axis, segmentDistance / safeRadius);
    quaternion.premultiply(delta);
    traveledDistance += segmentDistance;
  }

  quaternion.normalize();
  return { point, quaternion, traveledDistance };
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
    group.position.set(state.point.x, BALL_GROUND_Y, state.point.y);
    group.rotation.y = 0;
    mesh.position.y = visualRadius;
    mesh.quaternion.copy(state.quaternion);
    group.userData.traveledDistance = state.traveledDistance;
  }
}

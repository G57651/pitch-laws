import * as THREE from 'three';
import { BALL_GROUND_Y, ballRollStateAt } from './ball-motion';
import { updatePlayerAnimations, createPlayerModel, type PlayerAnimator, type PlayerTemplate } from './player-model';
import {
  TACTIC_PITCHES,
  actorBodyFacingAt,
  actorPointAt,
  actionCueKindLabel,
  type TacticActionCue,
  type TacticActor,
  type TacticScenario,
} from './tactics';

/** 与 TacticsCanvas 中球员根节点的草坪基准高度一致。 */
export const PLAYER_GROUP_BASE_Y = 0.015;
/** 接触错位 UI 预警阈值（真实物理米）：球面距触球区表面间隙超过该值提示对位偏移。 */
export const CONTACT_WARN_SURFACE_GAP_M = 0.4;
/** 球体包裹触球部位的嵌入深度提示上限（物理米）。 */
export const CONTACT_WARN_OVERLAP_M = 0.28;
/** 内置演示要求的触球误差容差（|球面间隙| 小于该值视为精确接触）。 */
export const CONTACT_DEMO_TOLERANCE_M = 0.12;

export interface CueContactReport {
  cueId: string;
  kind: TacticActionCue['kind'];
  kindLabel: string;
  touchParticipantId: string;
  /** 定义的触球表面点在场景世界坐标中的位置（脚背中点 / 指定触球者前额 / 双手掌心中点）。 */
  contactPoint: [number, number, number];
  /** 接触时刻足球球心世界坐标。 */
  ballCenter: [number, number, number];
  /** 足球底部离草皮高度（球路 height/arcHeight 的真实物理米含义）。 */
  ballBottomHeightM: number;
  /** 球面间隙 = 触球点与球心距离 − 视觉球半径（正值为离球间隙，负值为嵌入球内）。 */
  surfaceGapM: number;
  /** 触球点到球心的三维中心距离（物理米）。 */
  centerDistanceM: number;
  ok: boolean;
  warnings: string[];
  /** 扑救：球心沿手套外伸方向超出掌心面的距离（正值表示球在手套前方外侧）。 */
  ballBeyondGlovesM?: number;
  /** 扑救：球面到头部近似包络的净距（负值表示撞头）。 */
  ballHeadClearanceM?: number;
  /** 头球：球相对头部中心偏离前额法向的方向余弦（>0.35 为前额正前方半球）。 */
  foreheadAlignment?: number;
  /** 铲球：触球脚相对另一脚沿人物朝向的前伸量（物理米）。 */
  slideFootLeadM?: number;
  /** 触球点的外法向/外伸方向单位向量（前额朝向、手套伸展方向、脚背朝向），用于镜头/调整参考。 */
  outwardDirection: [number, number, number];
}

interface InternalContactSample {
  point: THREE.Vector3;
  outwardDir: THREE.Vector3;
  headCenter?: THREE.Vector3;
  extra: Record<string, number | undefined>;
}

function bonePosition(root: THREE.Object3D, name: string): THREE.Vector3 | null {
  const obj = root.getObjectByName(name);
  return obj ? obj.getWorldPosition(new THREE.Vector3()) : null;
}

/** 确定性的人物航向兜底：速度趋零时取所在或最近非零位移段的方向，保证测量结果纯确定。 */
function segmentFallbackHeading(actor: TacticActor, time: number): number {
  const wps = actor.waypoints;
  for (let i = 0; i < wps.length - 1; i += 1) {
    const a = wps[i];
    const b = wps[i + 1];
    const dx = b.x - a.x;
    const dz = b.y - a.y;
    if (dx * dx + dz * dz < 1e-4) continue;
    if (time >= a.t - 0.4 && time <= b.t + 0.4) return Math.atan2(dx, dz);
  }
  for (let i = 0; i < wps.length - 1; i += 1) {
    const dx = wps[i + 1].x - wps[i].x;
    const dz = wps[i + 1].y - wps[i].y;
    if (dx * dx + dz * dz >= 1e-4) return Math.atan2(dx, dz);
  }
  return 0;
}

/** 按画布完全相同的方式摆放球员外层 group（根位置贴草 PLAYER_Y=0.015，身体朝向 actorBodyFacingAt 显式 facing 优先，否则移动航向），不碰动画骨骼。 */
export function placePlayerGroupAtTime(group: THREE.Group, actor: TacticActor, time: number): void {
  const point = actorPointAt(actor, time);
  if (!point) return;
  group.position.set(point.x, PLAYER_GROUP_BASE_Y, point.y);
  group.rotation.set(0, actorBodyFacingAt(actor, time, segmentFallbackHeading(actor, time)), 0);
  group.updateMatrixWorld(true);
}

/** 在骨骼世界矩阵已更新到指定时间后，计算该动作的真实触球表面点及朝向向量。 */
export function computeActorContactSample(
  group: THREE.Object3D,
  animator: PlayerAnimator,
  cue: TacticActionCue,
): InternalContactSample | null {
  const visualScaleVec = animator.visual.getWorldScale(new THREE.Vector3());
  const s = Math.max(0.1, visualScaleVec.y || visualScaleVec.x || 1);
  if (cue.kind === 'slide-tackle') {
    const side = cue.foot === 'left' ? 'l' : 'r';
    const other = side === 'l' ? 'r' : 'l';
    const foot = bonePosition(group, `foot_${side}`);
    const toe = bonePosition(group, `ball_${side}`);
    const otherFoot = bonePosition(group, `foot_${other}`);
    if (!foot || !toe || !otherFoot) return null;
    // 脚背触球区：踝关节（foot_*）与跖趾关节（ball_*）连线中点。
    const point = foot.clone().lerp(toe, 0.5);
    const footDir = toe.clone().sub(foot);
    if (footDir.lengthSq() > 1e-8) footDir.normalize();
    const playerForward = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), (group as THREE.Group).rotation?.y ?? 0);
    const slideFootLead = point.clone().sub(otherFoot).dot(playerForward);
    return { point, outwardDir: footDir, extra: { slideFootLeadM: slideFootLead } };
  }
  if (cue.kind === 'header-contest') {
    const head = group.getObjectByName('Head');
    if (!head) return null;
    const headCenter = head.getWorldPosition(new THREE.Vector3());
    const headQ = head.getWorldQuaternion(new THREE.Quaternion());
    const forwardDir = animator.headLocalForward.clone().applyQuaternion(headQ).normalize();
    const offsetLocal = animator.headLocalForward
      .clone()
      .multiplyScalar(0.115)
      .addScaledVector(animator.headLocalUp, 0.055);
    // 前额面：颅骨枢轴向面部前方 0.12 模型米（约 12cm，真实前额深度）、上移 0.03 模型米。
    const point = headCenter.clone().add(offsetLocal.applyQuaternion(headQ).multiplyScalar(s));
    return { point, outwardDir: forwardDir, headCenter, extra: {} };
  }
  // 扑救：左右手腕沿前臂轴向指尖延伸 0.085 模型米得到左右掌心点，双手扑救区域取两掌心点中点。
  const wristL = bonePosition(group, 'hand_l');
  const wristR = bonePosition(group, 'hand_r');
  const elbowL = bonePosition(group, 'lowerarm_l');
  const elbowR = bonePosition(group, 'lowerarm_r');
  const shoulderL = bonePosition(group, 'upperarm_l');
  const shoulderR = bonePosition(group, 'upperarm_r');
  const headCenter = bonePosition(group, 'Head');
  if (!wristL || !wristR || !elbowL || !elbowR || !shoulderL || !shoulderR || !headCenter) return null;
  const palmL = wristL.clone().addScaledVector(wristL.clone().sub(elbowL).normalize(), 0.085 * s);
  const palmR = wristR.clone().addScaledVector(wristR.clone().sub(elbowR).normalize(), 0.085 * s);
  const mid = palmL.clone().add(palmR).multiplyScalar(0.5);
  const shoulderMid = shoulderL.clone().add(shoulderR).multiplyScalar(0.5);
  const outwardDir = mid.clone().sub(shoulderMid);
  if (outwardDir.lengthSq() > 1e-8) outwardDir.normalize();
  else outwardDir.set(0, 0, 1).applyQuaternion(group.getWorldQuaternion(new THREE.Quaternion()));
  return { point: mid, outwardDir, headCenter, extra: {} };
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

/** 根据已计算的接触样本与球心坐标生成纯数据报告（可序列化、无 Three 对象泄漏）。 */
export function buildCueContactReport(
  cue: TacticActionCue,
  touchParticipantId: string,
  sample: InternalContactSample,
  ballCenter: THREE.Vector3,
  ballBottomHeight: number,
  ballVisualRadius: number,
): CueContactReport {
  const centerDistance = sample.point.distanceTo(ballCenter);
  const surfaceGap = centerDistance - ballVisualRadius;
  const warnings: string[] = [];
  const extra: Record<string, number | undefined> = { ...sample.extra };

  if (surfaceGap > CONTACT_WARN_SURFACE_GAP_M) {
    warnings.push(`触球部位距球面间隙约 ${surfaceGap.toFixed(2)}m（超过 ${CONTACT_WARN_SURFACE_GAP_M}m 对位提示阈值）`);
  } else if (surfaceGap < -CONTACT_WARN_OVERLAP_M) {
    warnings.push(`球体包裹触球部位过深（嵌入约 ${Math.abs(surfaceGap).toFixed(2)}m）`);
  }

  if (cue.kind === 'header-contest' && sample.headCenter) {
    const fromHead = ballCenter.clone().sub(sample.headCenter);
    const align = fromHead.lengthSq() > 1e-8 ? fromHead.clone().normalize().dot(sample.outwardDir) : -1;
    extra.foreheadAlignment = align;
    if (align < 0.35) warnings.push('球不在前额朝向的正前方区域（疑似撞向头顶/侧颈）');
  } else if (cue.kind === 'goalkeeper-dive' && sample.headCenter) {
    const beyond = ballCenter.clone().sub(sample.point).dot(sample.outwardDir);
    const headClear = ballCenter.distanceTo(sample.headCenter) - ballVisualRadius - 0.13;
    extra.ballBeyondGlovesM = beyond;
    extra.ballHeadClearanceM = headClear;
    if (beyond < ballVisualRadius * 0.35) {
      warnings.push('球心位于双手扑救区后方或体侧（手套未挡在来球与身体之间），请向手套伸展外侧调整球路');
    }
    if (headClear < 0.12) {
      warnings.push(`扑救接触时球距头部过近（净距约 ${headClear.toFixed(2)}m），请调整球路位置/弧顶避免球压向头部`);
    }
  } else if (cue.kind === 'slide-tackle') {
    const lead = extra.slideFootLeadM ?? 0;
    if (lead < 0.25) warnings.push(`触球脚前伸不足（仅领先另一脚 ${lead.toFixed(2)}m），请确认触球脚与接触时刻`);
  }

  return {
    cueId: cue.id,
    kind: cue.kind,
    kindLabel: actionCueKindLabel(cue),
    touchParticipantId,
    contactPoint: [round4(sample.point.x), round4(sample.point.y), round4(sample.point.z)],
    ballCenter: [round4(ballCenter.x), round4(ballCenter.y), round4(ballCenter.z)],
    ballBottomHeightM: round4(ballBottomHeight),
    surfaceGapM: round4(surfaceGap),
    centerDistanceM: round4(centerDistance),
    ok: warnings.length === 0,
    warnings,
    outwardDirection: [round4(sample.outwardDir.x), round4(sample.outwardDir.y), round4(sample.outwardDir.z)],
    ...(extra.ballBeyondGlovesM !== undefined ? { ballBeyondGlovesM: round4(extra.ballBeyondGlovesM) } : {}),
    ...(extra.ballHeadClearanceM !== undefined ? { ballHeadClearanceM: round4(extra.ballHeadClearanceM) } : {}),
    ...(extra.foreheadAlignment !== undefined ? { foreheadAlignment: round4(extra.foreheadAlignment) } : {}),
    ...(extra.slideFootLeadM !== undefined ? { slideFootLeadM: round4(extra.slideFootLeadM) } : {}),
  };
}

export function touchParticipantIdForCue(cue: TacticActionCue): string {
  if (cue.kind === 'header-contest') return cue.headerTouchId || cue.actorId;
  return cue.actorId;
}

/**
 * 给定已按 time 摆放外层 group 并调用过 updatePlayerAnimations 的外层容器集合，测量指定动作的真实接触报告。
 * outerGroups 的 value 需设置 userData.animator（与 TacticsCanvas 一致）。
 */
export function samplePlayerContactAtTime(
  actors: TacticActor[],
  outerGroups: Map<string, THREE.Group>,
  cue: TacticActionCue,
  allCues: TacticActionCue[],
  time = cue.contactTime,
): { sample: InternalContactSample; touchParticipantId: string } | null {
  for (const actor of actors) {
    if (actor.kind !== 'player') continue;
    const group = outerGroups.get(actor.id);
    if (group) placePlayerGroupAtTime(group, actor, time);
  }
  updatePlayerAnimations(actors, outerGroups, time, allCues);
  for (const group of outerGroups.values()) group.updateMatrixWorld(true);

  const touchId = touchParticipantIdForCue(cue);
  const touchGroup = outerGroups.get(touchId);
  const animator = touchGroup?.userData.animator as PlayerAnimator | undefined;
  if (!touchGroup || !animator) return null;
  const sample = computeActorContactSample(touchGroup, animator, cue);
  if (!sample) return null;
  return { sample, touchParticipantId: touchId };
}

export function measureCueContactWithGroups(
  actors: TacticActor[],
  outerGroups: Map<string, THREE.Group>,
  ball: TacticActor | undefined,
  cue: TacticActionCue,
  ballVisualRadius: number,
  allCues: TacticActionCue[],
  time = cue.contactTime,
): CueContactReport | null {
  const found = samplePlayerContactAtTime(actors, outerGroups, cue, allCues, time);
  if (!found) return null;
  const { sample, touchParticipantId } = found;
  const state = ball ? ballRollStateAt(ball, time, ballVisualRadius) : { point: { x: sample.point.x, y: sample.point.z }, height: sample.point.y, quaternion: new THREE.Quaternion() };
  const ballCenter = new THREE.Vector3(
    state.point.x,
    BALL_GROUND_Y + (state as { height: number }).height + ballVisualRadius,
    state.point.y,
  );
  const ballBottom = (state as { height: number }).height;
  return buildCueContactReport(cue, touchParticipantId, sample, ballCenter, ballBottom, ballVisualRadius);
}

export interface ContactEvaluator {
  evaluate: (scenario: TacticScenario) => CueContactReport[];
  dispose: () => void;
}

/**
 * 创建复用的离屏接触几何评估器：只为真实存在的动作创建骨架副本（不参与渲染，不改场景状态），
 * 在场景/关键帧/动作参数变化时对每条动作计算一次 contactTime 的真实骨架世界坐标接触间距。
 */
export function createContactEvaluator(template: PlayerTemplate): ContactEvaluator {
  const cache = new Map<string, { outer: THREE.Group; signature: string }>();

  const dispose = () => {
    for (const entry of cache.values()) entry.outer.removeFromParent();
    cache.clear();
  };

  const evaluate = (scenario: TacticScenario): CueContactReport[] => {
    const pitch = TACTIC_PITCHES[scenario.mode];
    const cues = scenario.actionCues ?? [];
    if (cues.length === 0) return [];
    const outerGroups = new Map<string, THREE.Group>();
    const activeIds = new Set(scenario.actors.map((a) => a.id));
    for (const [id, entry] of cache) {
      if (!activeIds.has(id)) {
        entry.outer.removeFromParent();
        cache.delete(id);
      }
    }
    for (const actor of scenario.actors) {
      if (actor.kind !== 'player') continue;
      const signature = `${actor.id}:${actor.team}:${actor.number}:${actor.isGoalkeeper ? 1 : 0}`;
      let entry = cache.get(actor.id);
      if (!entry || entry.signature !== signature) {
        const { root: modelRoot, animator } = createPlayerModel(actor, pitch.tokenScale, template);
        const outer = new THREE.Group();
        outer.add(modelRoot);
        outer.userData.animator = animator;
        entry = { outer, signature };
        cache.set(actor.id, entry);
      }
      outerGroups.set(actor.id, entry.outer);
    }
    const ball = scenario.actors.find((a) => a.kind === 'ball');
    const reports: CueContactReport[] = [];
    for (const cue of cues) {
      const report = measureCueContactWithGroups(
        scenario.actors,
        outerGroups,
        ball,
        cue,
        pitch.ballVisualRadius,
        cues,
        cue.contactTime,
      );
      if (report) reports.push(report);
    }
    return reports;
  };

  return { evaluate, dispose };
}

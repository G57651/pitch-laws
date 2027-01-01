import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import {
  LOCOMOTION_ANCHORS,
  LOCOMOTION_NATIVE_STRIDE,
  actorGaitPhase,
  actorLocomotionSpeed,
  actorMotionSpeed,
  actorTurnRate,
  bodySpeedForSpeed,
  PHYSICAL_PLAYER_HEIGHT_M,
  footStanceWeightsForPhase,
  locomotionWeightsForSpeed,
  mapGaitPhaseToClip,
  strideScaleForBodySpeed,
  type LocomotionWeights,
} from './player-motion';
import { tacticTeamColor, type TacticActionCue, type TacticActor } from './tactics';
import {
  ACTION_CLIP_INFO,
  actionPlaybackForParticipant,
  resolveActiveCueForPlayer,
} from './action-motion';

export const PLAYER_MODEL_URL = '/models/players/player-athlete.glb';

type BaseKitPiece = 'shirt' | 'shorts' | 'socks' | 'boots';
type KitPiece = BaseKitPiece | 'gloves' | 'collar';
type LocomotionKind = 'idle' | 'walk' | 'jog' | 'sprint';

interface TrackData {
  times: ArrayLike<number>;
  values: ArrayLike<number>;
}

interface PreparedLocomotionClip {
  duration: number;
  rotations: Map<string, TrackData>;
  pelvisPosition: TrackData | null;
}

interface PreparedLocomotion {
  clips: (PreparedLocomotionClip | null)[];
  boneNames: string[];
}

interface BoneTrackSlot {
  bone: THREE.Bone | null;
  tracks: (TrackData | undefined)[];
}

export interface PlayerTemplate {
  scene: THREE.Group;
  body: THREE.SkinnedMesh;
  clothing: Record<KitPiece, THREE.BufferGeometry | null>;
  animations: THREE.AnimationClip[];
}

export interface ActionLayerDebugInfo {
  id: string;
  kind: string;
  clipName: string;
  weight: number;
  clipTime: number;
  phase: string;
  isHeaderToucher: boolean;
}

export interface PlayerAnimator {
  modelRoot: THREE.Group;
  visual: THREE.Object3D;
  prepared: PreparedLocomotion | null;
  slots: BoneTrackSlot[];
  pelvisPosTracks: (TrackData | null)[];
  bones: Map<string, THREE.Bone>;
  pelvisRestLocal: THREE.Vector3;
  pelvisUpLocal: THREE.Vector3;
  pelvisUpModelVertical: number;
  tokenScale: number;
  /** 静止模型空间下 Head 骨骼局部系中指向面部正前与额头上方的单位向量（用于前额触球点）。 */
  headLocalForward: THREE.Vector3;
  headLocalUp: THREE.Vector3;
  actionBones: Array<{ bone: THREE.Bone | null; name: string; restQ: THREE.Quaternion }>;
  floorBones: Array<{ bone: THREE.Bone; restY: number }>;
  actionClips: Map<string, PreparedLocomotionClip> | null;
  lastActionInfo: ActionLayerDebugInfo | null;
}

export const GOALKEEPER_KIT = {
  shirt: '#6D3DF5',
  shorts: '#241B46',
  socks: '#5A30D8',
  gloves: '#E4F75A',
} as const;

const BODY_HEIGHT = 1.79;
const WORLD_X = new THREE.Vector3(1, 0, 0);
const WORLD_Z = new THREE.Vector3(0, 0, 1);

const LOCOMOTION_CLIP_NAMES: Record<LocomotionKind, string> = {
  idle: 'Idle_Loop',
  walk: 'Walk_Loop',
  jog: 'Jog_Fwd_Loop',
  sprint: 'Sprint_Loop',
};

const HELPER_BONE_NAMES = [
  'pelvis',
  'spine_01',
  'thigh_l',
  'thigh_r',
  'calf_l',
  'calf_r',
  'foot_l',
  'foot_r',
];

function findSkinnedBody(scene: THREE.Object3D): THREE.SkinnedMesh | null {
  let fallback: THREE.SkinnedMesh | null = null;
  scene.traverse((object) => {
    const mesh = object as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    if (!fallback) fallback = mesh;
    if (mesh.name.includes('M_Human_Body') || mesh.name.includes('Human_Male_Body')) {
      fallback = mesh;
    }
  });
  return fallback;
}

function cloneGeometryAttribute(attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) {
  const source = attribute as THREE.BufferAttribute & {
    data?: { array: ArrayLike<number> & { constructor: new (length: number) => ArrayLike<number> } };
  };
  const ArrayType =
    source.data?.array?.constructor ??
    (attribute.array as unknown as {
      constructor: new (length: number) => ArrayLike<number>;
    }).constructor;
  const values = new ArrayType(attribute.count * attribute.itemSize) as Float32Array;
  for (let index = 0; index < attribute.count; index += 1) {
    const offset = index * attribute.itemSize;
    values[offset] = attribute.getX(index);
    if (attribute.itemSize > 1) values[offset + 1] = attribute.getY(index);
    if (attribute.itemSize > 2) values[offset + 2] = attribute.getZ(index);
    if (attribute.itemSize > 3) values[offset + 3] = attribute.getW(index);
  }
  return new THREE.BufferAttribute(values, attribute.itemSize, attribute.normalized);
}

function extractClothingGeometry(
  body: THREE.SkinnedMesh,
  predicate: (x: number, y: number, z: number) => boolean,
  inflate: number,
): THREE.BufferGeometry | null {
  const geometry = body.geometry;
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const index = geometry.getIndex();
  if (!position || !normal) return null;
  const sourceIndices = index
    ? Array.from(index.array)
    : Array.from({ length: position.count }, (_, value) => value);
  const selected: number[] = [];
  for (let cursor = 0; cursor < sourceIndices.length; cursor += 3) {
    const a = sourceIndices[cursor];
    const b = sourceIndices[cursor + 1];
    const c = sourceIndices[cursor + 2];
    const selectedTriangle =
      predicate(position.getX(a), position.getY(a), position.getZ(a)) ||
      predicate(position.getX(b), position.getY(b), position.getZ(b)) ||
      predicate(position.getX(c), position.getY(c), position.getZ(c));
    if (selectedTriangle) selected.push(a, b, c);
  }
  if (selected.length === 0) return null;

  const next = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (name === 'position') {
      const values = new Float32Array(position.count * 3);
      for (let vertex = 0; vertex < position.count; vertex += 1) {
        values[vertex * 3] = position.getX(vertex) + normal.getX(vertex) * inflate;
        values[vertex * 3 + 1] = position.getY(vertex) + normal.getY(vertex) * inflate;
        values[vertex * 3 + 2] = position.getZ(vertex) + normal.getZ(vertex) * inflate;
      }
      next.setAttribute(name, new THREE.BufferAttribute(values, 3));
    } else {
      next.setAttribute(name, cloneGeometryAttribute(attribute));
    }
  }
  next.setIndex(selected);
  next.computeBoundingBox();
  next.computeBoundingSphere();
  return next;
}

export async function loadPlayerTemplate(url = PLAYER_MODEL_URL): Promise<PlayerTemplate> {
  const gltf = await new GLTFLoader().loadAsync(url);
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const body = findSkinnedBody(scene);
  if (!body) throw new Error('球员模型缺少可用的骨骼网格');

  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.userData.shared = true;
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  });

  const torsoShirt = (x: number, y: number) => Math.abs(x) < 0.215 && y > 0.98 && y < 1.59;
  const clothing: PlayerTemplate['clothing'] = {
    shirt: extractClothingGeometry(
      body,
      (x, y) => {
        const absX = Math.abs(x);
        // 所有球员统一使用这一固定球衣版型与袖长，守门员仅更换配色与手套。
        const shortSleeve = absX >= 0.18 && absX < 0.52 && y > 1.24 && y < 1.56;
        return torsoShirt(x, y) || shortSleeve;
      },
      0.008,
    ),
    shorts: extractClothingGeometry(
      body,
      (x, y) => Math.abs(x) < 0.24 && y > 0.72 && y < 1.08,
      0.008,
    ),
    socks: extractClothingGeometry(
      body,
      (x, y) => Math.abs(x) < 0.21 && y > 0.05 && y < 0.47,
      0.006,
    ),
    boots: extractClothingGeometry(
      body,
      (x, y) => Math.abs(x) < 0.22 && y < 0.095,
      0.01,
    ),
    gloves: extractClothingGeometry(
      body,
      (x, y, z) => Math.abs(x) >= 0.724 && Math.abs(x) <= 0.945 && y > 1.3 && y < 1.495 && Math.abs(z) < 0.14,
      0.013,
    ),
    collar: extractClothingGeometry(
      body,
      (x, y) => Math.abs(x) < 0.135 && y > 1.534 && y < 1.574,
      0.01,
    ),
  };
  for (const geometry of Object.values(clothing)) {
    if (geometry) geometry.userData.shared = true;
  }

  return { scene, body, clothing, animations: gltf.animations };
}

function hashSeed(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

function cloneSharedMaterial(material: THREE.Material): THREE.Material {
  const clone = material.clone();
  clone.userData.keepTextures = true;
  return clone;
}

function findBone(root: THREE.Object3D, name: string): THREE.Bone | null {
  const object = root.getObjectByName(name);
  if (!object) return null;
  const bone = object as THREE.Bone;
  return bone.isBone ? bone : null;
}

const NODE_CHAIN: THREE.Object3D[] = [];

function modelQuaternionRelative(visual: THREE.Object3D, obj: THREE.Object3D, out: THREE.Quaternion): THREE.Quaternion {
  NODE_CHAIN.length = 0;
  let current: THREE.Object3D | null = obj;
  while (current && current !== visual) {
    NODE_CHAIN.push(current);
    current = current.parent;
  }
  out.identity();
  for (let i = NODE_CHAIN.length - 1; i >= 0; i -= 1) out.multiply(NODE_CHAIN[i].quaternion);
  return out.normalize();
}

const LOCOMOTION_KINDS: LocomotionKind[] = ['idle', 'walk', 'jog', 'sprint'];

const PREPARED_LOCOMOTION_CACHE = new WeakMap<THREE.AnimationClip[], PreparedLocomotion>();

function prepareLocomotionClips(animations: THREE.AnimationClip[]): PreparedLocomotion | null {
  const cached = PREPARED_LOCOMOTION_CACHE.get(animations);
  if (cached) return cached;

  const clips: (PreparedLocomotionClip | null)[] = LOCOMOTION_KINDS.map((kind) => {
    const clip = animations.find((item) => item.name === LOCOMOTION_CLIP_NAMES[kind]);
    if (!clip) return null;
    const rotations = new Map<string, TrackData>();
    let pelvisPosition: TrackData | null = null;
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      if (dot <= 0) continue;
      const nodeName = track.name.slice(0, dot);
      const prop = track.name.slice(dot + 1);
      if (prop === 'quaternion') rotations.set(nodeName, { times: track.times, values: track.values });
      else if (prop === 'position' && nodeName === 'pelvis') pelvisPosition = { times: track.times, values: track.values };
    }
    return { duration: clip.duration, rotations, pelvisPosition };
  });
  if (clips.every((c) => !c)) return null;

  const boneSet = new Set<string>();
  for (const c of clips) {
    if (c) for (const name of c.rotations.keys()) boneSet.add(name);
  }
  const prepared: PreparedLocomotion = { clips, boneNames: Array.from(boneSet).sort() };
  PREPARED_LOCOMOTION_CACHE.set(animations, prepared);
  return prepared;
}

const PREPARED_ACTION_CACHE = new WeakMap<THREE.AnimationClip[], Map<string, PreparedLocomotionClip>>();

function prepareActionClips(animations: THREE.AnimationClip[]): Map<string, PreparedLocomotionClip> | null {
  const cached = PREPARED_ACTION_CACHE.get(animations);
  if (cached) return cached;
  const result = new Map<string, PreparedLocomotionClip>();
  for (const name of Object.keys(ACTION_CLIP_INFO)) {
    const clip = animations.find((item) => item.name === name);
    if (!clip) continue;
    const rotations = new Map<string, TrackData>();
    let pelvisPosition: TrackData | null = null;
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      if (dot <= 0) continue;
      const nodeName = track.name.slice(0, dot);
      const prop = track.name.slice(dot + 1);
      if (prop === 'quaternion') rotations.set(nodeName, { times: track.times, values: track.values });
      else if (prop === 'position' && nodeName === 'pelvis') pelvisPosition = { times: track.times, values: track.values };
    }
    result.set(name, { duration: clip.duration, rotations, pelvisPosition });
  }
  if (result.size === 0) return null;
  PREPARED_ACTION_CACHE.set(animations, result);
  return result;
}

function findKeyframeIndex(times: ArrayLike<number>, t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const SLERP_NEXT_Q = new THREE.Quaternion();

function sampleRotationTrack(track: TrackData, duration: number, time: number, out: THREE.Quaternion): THREE.Quaternion {
  const times = track.times;
  const values = track.values;
  const last = times.length - 1;
  if (last <= 0) {
    out.set(values[0], values[1], values[2], values[3]);
    return out.normalize();
  }
  const t = Math.max(0, Math.min(duration, time));
  const i0 = Math.min(last - 1, findKeyframeIndex(times, t));
  const i1 = Math.min(last, i0 + 1);
  const t0 = times[i0];
  const t1 = times[i1];
  const alpha = Math.max(0, Math.min(1, (t - t0) / Math.max(1e-8, t1 - t0)));
  out.set(values[i0 * 4], values[i0 * 4 + 1], values[i0 * 4 + 2], values[i0 * 4 + 3]);
  SLERP_NEXT_Q.set(values[i1 * 4], values[i1 * 4 + 1], values[i1 * 4 + 2], values[i1 * 4 + 3]);
  return out.slerp(SLERP_NEXT_Q, alpha).normalize();
}

function samplePositionTrack(track: TrackData, duration: number, time: number, out: THREE.Vector3): THREE.Vector3 {
  const times = track.times;
  const values = track.values;
  const last = times.length - 1;
  if (last <= 0) return out.set(values[0], values[1], values[2]);
  const t = Math.max(0, Math.min(duration, time));
  const i0 = Math.min(last - 1, findKeyframeIndex(times, t));
  const i1 = i0 + 1;
  const t0 = times[i0];
  const t1 = i1 < times.length ? times[i1] : duration;
  const alpha = Math.max(0, Math.min(1, (t - t0) / Math.max(1e-8, t1 - t0)));
  const i1Safe = i1 <= last ? i1 : 0;
  const x0 = values[i0 * 3];
  const y0 = values[i0 * 3 + 1];
  const z0 = values[i0 * 3 + 2];
  return out.set(
    x0 + (values[i1Safe * 3] - x0) * alpha,
    y0 + (values[i1Safe * 3 + 1] - y0) * alpha,
    z0 + (values[i1Safe * 3 + 2] - z0) * alpha,
  );
}

function modelPositionRelative(visual: THREE.Object3D, obj: THREE.Object3D, out: THREE.Vector3): THREE.Vector3 {
  obj.getWorldPosition(out);
  return visual.worldToLocal(out);
}

const SAMPLE_Q: THREE.Quaternion[] = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()];
const ACC_Q = new THREE.Quaternion();
const SAMPLE_V: THREE.Vector3[] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

function blendTrackSamples(weights: number[], times: number[], durations: number[], clipTracks: (TrackData | null | undefined)[], isPosition: boolean, targetQ?: THREE.Quaternion, targetV?: THREE.Vector3): void {
  if (isPosition && targetV) {
    // Position tracks are linearly interpolated and weighted-averaged.
    targetV.set(0, 0, 0);
    let sumW = 0;
    for (let c = 0; c < 4; c += 1) {
      const w = weights[c];
      const track = clipTracks[c];
      if (!track || w <= 1e-6) continue;
      samplePositionTrack(track, durations[c], times[c], SAMPLE_V[c]);
      targetV.addScaledVector(SAMPLE_V[c], w);
      sumW += w;
    }
    if (sumW > 1e-6) targetV.multiplyScalar(1 / sumW);
    return;
  }
  if (!targetQ) return;
  ACC_Q.identity();
  let accW = 0;
  for (let c = 0; c < 4; c += 1) {
    const w = weights[c];
    const track = clipTracks[c];
    if (!track || w <= 1e-6) continue;
    sampleRotationTrack(track, durations[c], times[c], SAMPLE_Q[c]);
    if (accW <= 1e-9) {
      ACC_Q.copy(SAMPLE_Q[c]);
      accW = w;
    } else {
      ACC_Q.slerp(SAMPLE_Q[c], w / (accW + w));
      accW += w;
    }
  }
  targetQ.copy(ACC_Q).normalize();
}

function createPlayerAnimator(
  modelRoot: THREE.Group,
  visual: THREE.Object3D,
  animations: THREE.AnimationClip[],
  tokenScale: number,
): PlayerAnimator {
  const bones = new Map<string, THREE.Bone>();
  for (const name of HELPER_BONE_NAMES) {
    const bone = findBone(visual, name);
    if (bone) bones.set(name, bone);
  }
  const prepared = prepareLocomotionClips(animations);
  const actionPrepared = prepareActionClips(animations);
  const actionBoneSet = new Set<string>();
  if (actionPrepared) {
    for (const clip of actionPrepared.values()) {
      for (const name of clip.rotations.keys()) actionBoneSet.add(name);
    }
  }
  const actionBones = Array.from(actionBoneSet).sort().map((name) => {
    const bone = findBone(visual, name);
    return { name, bone, restQ: bone ? bone.quaternion.clone() : new THREE.Quaternion() };
  });
  const slots: BoneTrackSlot[] = [];
  const pelvisPosTracks: (TrackData | null)[] = [];
  if (prepared) {
    for (const boneName of prepared.boneNames) {
      slots.push({
        bone: findBone(visual, boneName),
        tracks: prepared.clips.map((clip) => clip?.rotations.get(boneName)),
      });
    }
    for (const clip of prepared.clips) pelvisPosTracks.push(clip?.pelvisPosition ?? null);
  }

  const pelvis = bones.get('pelvis');
  const pelvisRestLocal = pelvis ? pelvis.position.clone() : new THREE.Vector3();
  let pelvisUpLocal = new THREE.Vector3(0, 0, 1);
  let pelvisUpModelVertical = 1;
  if (pelvis?.parent) {
    visual.updateMatrixWorld(true);
    const parentWorldQ = pelvis.parent.getWorldQuaternion(new THREE.Quaternion());
    pelvisUpLocal = new THREE.Vector3(0, 1, 0).applyQuaternion(parentWorldQ.clone().invert()).normalize();
    const parentModelQ = modelQuaternionRelative(visual, pelvis.parent, new THREE.Quaternion());
    pelvisUpModelVertical = Math.max(0.2, pelvisUpLocal.clone().applyQuaternion(parentModelQ).y);
  }

  const floorBones: Array<{ bone: THREE.Bone; restY: number }> = [];
  visual.updateMatrixWorld(true);
  for (const name of ['foot_l', 'foot_r', 'ball_l', 'ball_r']) {
    const b = findBone(visual, name);
    if (b) floorBones.push({ bone: b, restY: modelPositionRelative(visual, b, new THREE.Vector3()).y });
  }

  const headBone = bones.get('Head');
  const headRestModelQ = headBone ? modelQuaternionRelative(visual, headBone, new THREE.Quaternion()) : new THREE.Quaternion();
  const headLocalForward = new THREE.Vector3(0, 0, 1).applyQuaternion(headRestModelQ.clone().invert()).normalize();
  const headLocalUp = new THREE.Vector3(0, 1, 0).applyQuaternion(headRestModelQ.clone().invert()).normalize();

  return {
    modelRoot,
    visual,
    prepared,
    slots,
    pelvisPosTracks,
    bones,
    pelvisRestLocal,
    pelvisUpLocal,
    pelvisUpModelVertical,
    tokenScale,
    headLocalForward,
    headLocalUp,
    actionBones,
    floorBones,
    actionClips: actionPrepared,
    lastActionInfo: null,
  };
}

function createKitMesh(
  source: THREE.BufferGeometry | null,
  material: THREE.MeshStandardMaterial,
  name: string,
  body: THREE.SkinnedMesh,
  parent: THREE.Object3D,
): void {
  if (!source) return;
  const cloth = new THREE.SkinnedMesh(source, material);
  cloth.name = name;
  cloth.frustumCulled = false;
  cloth.castShadow = true;
  cloth.receiveShadow = true;
  cloth.bind(body.skeleton, body.bindMatrix);
  cloth.bindMatrixInverse.copy(body.bindMatrixInverse);
  parent.add(cloth);
}

export function createPlayerModel(
  actor: TacticActor,
  scale: number,
  template: PlayerTemplate,
): { root: THREE.Group; animator: PlayerAnimator } {
  const root = new THREE.Group();
  const visual = cloneSkeleton(template.scene) as THREE.Group;
  const isGoalkeeper = actor.kind === 'player' && actor.isGoalkeeper === true;
  const seed = hashSeed(`${actor.id}:${actor.number}`);
  const skinTints = ['#ffffff', '#f1d0b8', '#c18f6d', '#9d7052'];
  const hairTints = ['#ffffff', '#a38a72', '#5c493b', '#2a211b'];
  const heightScale = [0.97, 1, 1.03][seed % 3];
  void scale; // 视觉身高固定为真实人体身高（物理米），不再乘 tokenScale。
  const targetHeight = PHYSICAL_PLAYER_HEIGHT_M * heightScale;
  visual.scale.setScalar(targetHeight / BODY_HEIGHT);

  let bodyMesh: THREE.SkinnedMesh | null = null;
  visual.traverse((object) => {
    const mesh = object as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    if (mesh.name.includes('M_Human_Body') || mesh.name.includes('Human_Male_Body')) {
      bodyMesh = mesh;
    }
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const sourceMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const clonedMaterials = sourceMaterials.map((material) => {
      const clone = cloneSharedMaterial(material);
      const standard = clone as THREE.MeshStandardMaterial;
      if (standard.color) {
        if (mesh.name.includes('M_Human_Body') || mesh.name.includes('Human_Male_Body')) {
          standard.color.multiply(new THREE.Color(skinTints[seed % skinTints.length]));
        } else if (mesh.name.toLowerCase().includes('hair')) {
          standard.color.multiply(new THREE.Color(hairTints[(seed >> 2) % hairTints.length]));
        }
      }
      return clone;
    });
    mesh.material = Array.isArray(mesh.material) ? clonedMaterials : clonedMaterials[0];
  });
  const resolvedBody = bodyMesh as THREE.SkinnedMesh | null;
  if (!resolvedBody) {
    root.add(visual);
    return { root, animator: createPlayerAnimator(root, visual, template.animations, scale) };
  }

  const teamColor = tacticTeamColor(actor.team);
  const shirtColor = isGoalkeeper ? GOALKEEPER_KIT.shirt : teamColor;
  const kitMaterials: Record<BaseKitPiece | 'gloves', THREE.MeshStandardMaterial> = {
    shirt: new THREE.MeshStandardMaterial({ color: shirtColor, roughness: 0.68, metalness: 0.01 }),
    shorts: new THREE.MeshStandardMaterial({
      color: isGoalkeeper ? GOALKEEPER_KIT.shorts : '#17251f',
      roughness: 0.78,
    }),
    socks: new THREE.MeshStandardMaterial({
      color: isGoalkeeper ? GOALKEEPER_KIT.socks : teamColor,
      roughness: 0.8,
    }),
    boots: new THREE.MeshStandardMaterial({ color: '#0a131a', roughness: 0.42, metalness: 0.06 }),
    gloves: new THREE.MeshStandardMaterial({ color: GOALKEEPER_KIT.gloves, roughness: 0.56, metalness: 0.02 }),
  };
  const parent = resolvedBody.parent ?? visual;
  const kitSources: Record<BaseKitPiece, THREE.BufferGeometry | null> = {
    shirt: template.clothing.shirt,
    shorts: template.clothing.shorts,
    socks: template.clothing.socks,
    boots: template.clothing.boots,
  };
  for (const piece of ['shirt', 'shorts', 'socks', 'boots'] as const) {
    createKitMesh(kitSources[piece], kitMaterials[piece], `Kit_${piece}`, resolvedBody, parent);
  }
  if (isGoalkeeper) {
    createKitMesh(template.clothing.gloves, kitMaterials.gloves, 'Kit_gloves', resolvedBody, parent);
    const collarMaterial = new THREE.MeshStandardMaterial({ color: teamColor, roughness: 0.65 });
    createKitMesh(template.clothing.collar, collarMaterial, 'Kit_collar', resolvedBody, parent);
  }

  root.add(visual);
  root.updateMatrixWorld(true);
  root.userData.kitRole = isGoalkeeper ? 'goalkeeper' : 'outfield';
  return { root, animator: createPlayerAnimator(root, visual, template.animations, scale) };
}

const Q_MODEL_A = new THREE.Quaternion();
const Q_MODEL_B = new THREE.Quaternion();
const Q_PARENT = new THREE.Quaternion();
const Q_CORR = new THREE.Quaternion();
const Q_TARGET = new THREE.Quaternion();
const Q_FOOT_SAVED = new THREE.Quaternion();
const P_PELVIS_TMP = new THREE.Vector3();
const V_FOOT = new THREE.Vector3();
const V_FOOT_R = new THREE.Vector3();
const V_HIP = new THREE.Vector3();
const V_KNEE = new THREE.Vector3();

function applyStrideAndTurnAdjustments(
  animator: PlayerAnimator,
  speed: number,
  weights: LocomotionWeights,
  moveWeight: number,
  turnRate: number,
  uGlobal: number,
): void {
  const { visual, bones } = animator;
  const bodySpeed = bodySpeedForSpeed(speed, animator.tokenScale);
  // Stride scale per active clip blended smoothly by locomotion weights.
  const movingSum = Math.max(1e-5, weights.walk + weights.jog + weights.sprint);
  const kWalk = strideScaleForBodySpeed(bodySpeed, LOCOMOTION_NATIVE_STRIDE.walk);
  const kJog = strideScaleForBodySpeed(bodySpeed, LOCOMOTION_NATIVE_STRIDE.jog);
  const kSprint = strideScaleForBodySpeed(bodySpeed, LOCOMOTION_NATIVE_STRIDE.sprint);
  const kBlend = (weights.walk * kWalk + weights.jog * kJog + weights.sprint * kSprint) / movingSum;

  visual.updateMatrixWorld(true);

  // Horizontal swing amplitude scale is uniform across the whole cycle (smooth in speed only),
  // so stance foot velocity is never jerked by height-threshold transitions and mocap knee timing stays intact.
  const scaleFactor = 1 + (kBlend - 1) * moveWeight;
  const footL = bones.get('foot_l');
  const footR = bones.get('foot_r');
  const stanceWeights = footStanceWeightsForPhase(uGlobal, weights);

  for (const side of ['l', 'r'] as const) {
    const thigh = bones.get(`thigh_${side}`);
    const calf = bones.get(`calf_${side}`);
    const foot = bones.get(`foot_${side}`);
    if (!thigh || !calf || !foot) continue;

    modelQuaternionRelative(visual, foot, Q_FOOT_SAVED);
    modelPositionRelative(visual, thigh, V_HIP);
    modelPositionRelative(visual, calf, V_KNEE);
    const dz = V_KNEE.z - V_HIP.z;
    const dy = V_KNEE.y - V_HIP.y;
    const hipPitchAngle = Math.atan2(dz, -dy);
    // Rotating a downward leg around +X by positive angle moves its foot toward -Z (backward).
    const deltaAngle = -(scaleFactor - 1) * hipPitchAngle;

    if (Math.abs(deltaAngle) > 1e-5) {
      modelQuaternionRelative(visual, thigh, Q_MODEL_A);
      Q_CORR.setFromAxisAngle(WORLD_X, deltaAngle);
      Q_TARGET.copy(Q_CORR).multiply(Q_MODEL_A).normalize();
      modelQuaternionRelative(visual, thigh.parent ?? visual, Q_PARENT);
      thigh.quaternion.copy(Q_PARENT.invert()).multiply(Q_TARGET).normalize();

      // Calf keeps mocap knee flexion; foot restores mocap ground-relative pitch (heel/toe roll).
      modelQuaternionRelative(visual, calf, Q_MODEL_B);
      foot.quaternion.copy(Q_MODEL_B.invert()).multiply(Q_FOOT_SAVED).normalize();
    }
  }

  // Gentle lean into turns from smoothed turn rate (pure function of timeline time).
  const spine = bones.get('spine_01');
  if (spine) {
    const bank = Math.max(-0.1, Math.min(0.1, -turnRate * 0.06));
    if (Math.abs(bank) > 1e-5) {
      modelQuaternionRelative(visual, spine, Q_MODEL_A);
      Q_CORR.setFromAxisAngle(WORLD_Z, bank);
      Q_TARGET.copy(Q_CORR).multiply(Q_MODEL_A).normalize();
      modelQuaternionRelative(visual, spine.parent ?? visual, Q_PARENT);
      spine.quaternion.copy(Q_PARENT.invert()).multiply(Q_TARGET).normalize();
    }
  }

  // Tame exaggerated cartoon hip bob around its rest height so the head stays composed (no bouncy stage-run).
  const pelvis = bones.get('pelvis');
  if (pelvis) {
    const bounceScale = 1 - 0.55 * moveWeight;
    P_PELVIS_TMP.copy(pelvis.position).sub(animator.pelvisRestLocal);
    const verticalOffset = P_PELVIS_TMP.dot(animator.pelvisUpLocal);
    pelvis.position.addScaledVector(animator.pelvisUpLocal, verticalOffset * (bounceScale - 1));
  }

  // Gently plant the stance foot at ground ankle height (~0.064m model) after hip amplitude scaling.
  if (pelvis && footL && footR) {
    visual.updateMatrixWorld(true);
    const flY = modelPositionRelative(visual, footL, V_FOOT).y;
    const frY = modelPositionRelative(visual, footR, V_FOOT_R).y;
    const stanceSum = stanceWeights.left + stanceWeights.right;
    if (stanceSum > 1e-4) {
      const targetAnkleY = 0.064;
      const weightedError = ((flY - targetAnkleY) * stanceWeights.left + (frY - targetAnkleY) * stanceWeights.right) / stanceSum;
      let dy = Math.max(-0.08, Math.min(0.08, -weightedError * moveWeight));
      // Never push either ankle below its ground rest clearance (~0.058m model) when support weight is active.
      dy = Math.max(dy, (0.058 - Math.min(flY, frY)) * moveWeight);
      pelvis.position.addScaledVector(animator.pelvisUpLocal, dy / animator.pelvisUpModelVertical);
    }
  }
}

const ACTION_Q_SCRATCH: THREE.Quaternion[] = [];
const ACTION_POS_SCRATCH = new THREE.Vector3();
const BZ_Q_A = new THREE.Quaternion();
const BZ_Q_B = new THREE.Quaternion();
const FLOOR_POS_TMP = new THREE.Vector3();
const FLOOR_Q_TMP = new THREE.Quaternion();
const FLOOR_UP_LOCAL = new THREE.Vector3();


function applyActionCueLayer(animator: PlayerAnimator, cues: TacticActionCue[] | undefined, actorId: string, time: number): void {
  if (!cues || cues.length === 0 || !animator.actionBones.length || !animator.actionClips) {
    animator.lastActionInfo = null;
    return;
  }
  const cue = resolveActiveCueForPlayer(cues, actorId, time);
  const playback = cue ? actionPlaybackForParticipant(cue, actorId, time) : null;
  if (!cue || !playback || playback.weight <= 1e-5) {
    animator.lastActionInfo = null;
    return;
  }
  const actionClip = animator.actionClips.get(playback.clipName);
  if (!actionClip) {
    animator.lastActionInfo = null;
    return;
  }
  const w = playback.weight;
  for (let i = 0; i < animator.actionBones.length; i += 1) {
    const { bone, name, restQ } = animator.actionBones[i];
    if (!bone) continue;
    const track = actionClip.rotations.get(name);
    if (!track) continue;
    if (!ACTION_Q_SCRATCH[i]) ACTION_Q_SCRATCH[i] = new THREE.Quaternion();
    const actionQ = ACTION_Q_SCRATCH[i];
    sampleRotationTrack(track, actionClip.duration, playback.clipTime, actionQ);
    // Quadratic de Casteljau spherical Bezier via natural rest pose: smooth curve without
    // antipodal geodesic branch flips, exact endpoints at w=0 (locomotion) and w=1 (action).
    BZ_Q_A.copy(bone.quaternion).slerp(restQ, w);
    BZ_Q_B.copy(restQ).slerp(actionQ, w);
    bone.quaternion.copy(BZ_Q_A).slerp(BZ_Q_B, w).normalize();
  }
  const pelvis = animator.bones.get('pelvis');
  if (pelvis && actionClip.pelvisPosition) {
    samplePositionTrack(actionClip.pelvisPosition, actionClip.duration, playback.clipTime, ACTION_POS_SCRATCH);
    pelvis.position.lerp(ACTION_POS_SCRATCH, playback.weight);
  }
  // Blended-pose grass floor protection: keep ankles/toes above rest ground clearance.
  if (pelvis && pelvis.parent && animator.floorBones.length > 0) {
    animator.visual.updateMatrixWorld(true);
    let deficit = 0;
    for (const item of animator.floorBones) {
      const y = modelPositionRelative(animator.visual, item.bone, FLOOR_POS_TMP).y;
      deficit = Math.max(deficit, item.restY - y);
    }
    if (deficit > 1e-4) {
      // Express model-space +Y unit lift in pelvis local position coordinates (exact under hip rotation and uniform visual scale).
      modelQuaternionRelative(animator.visual, pelvis.parent, FLOOR_Q_TMP);
      FLOOR_UP_LOCAL.set(0, 1, 0).applyQuaternion(FLOOR_Q_TMP.invert()).normalize();
      pelvis.position.addScaledVector(FLOOR_UP_LOCAL, Math.min(1, deficit));
    }
  }
  animator.lastActionInfo = {
    id: cue.id,
    kind: cue.kind,
    clipName: playback.clipName,
    weight: w,
    clipTime: playback.clipTime,
    phase: playback.phase,
    isHeaderToucher: playback.isHeaderToucher,
  };
}

export function updatePlayerAnimations(
  actors: TacticActor[],
  groups: Map<string, THREE.Group>,
  time: number,
  actionCues?: TacticActionCue[],
) {
  for (const actor of actors) {
    if (actor.kind !== 'player') continue;
    const group = groups.get(actor.id);
    const animator = group?.userData.animator as PlayerAnimator | undefined;
    if (!group || !animator) continue;

    const tokenScale = animator.tokenScale;
    const motionSpeed = actorMotionSpeed(actor, time);
    const blendSpeed = actorLocomotionSpeed(actor, time);
    const turnRate = actorTurnRate(actor, time);
    const weights = locomotionWeightsForSpeed(blendSpeed, tokenScale);
    const moveWeight = 1 - weights.idle;
    const phase = actorGaitPhase(actor, time, tokenScale);
    const uGlobal = (((phase / (Math.PI * 2)) % 1) + 1) % 1;

    if (animator.prepared) {
      const clips = animator.prepared.clips;
      const durations = [clips[0]?.duration ?? 1, clips[1]?.duration ?? 1, clips[2]?.duration ?? 1, clips[3]?.duration ?? 1];
      const idleDur = durations[0];
      const sampleTimes = [
        ((time % idleDur) + idleDur) % idleDur,
        mapGaitPhaseToClip(uGlobal, LOCOMOTION_ANCHORS.walk) * durations[1],
        mapGaitPhaseToClip(uGlobal, LOCOMOTION_ANCHORS.jog) * durations[2],
        mapGaitPhaseToClip(uGlobal, LOCOMOTION_ANCHORS.sprint) * durations[3],
      ];
      const wList = [weights.idle, weights.walk, weights.jog, weights.sprint];

      // Deterministic pure-time sampling: unconditionally writes every driven bone every update.
      for (const slot of animator.slots) {
        if (!slot.bone) continue;
        blendTrackSamples(wList, sampleTimes, durations, slot.tracks, false, slot.bone.quaternion);
      }
      const pelvis = animator.bones.get('pelvis');
      if (pelvis) blendTrackSamples(wList, sampleTimes, durations, animator.pelvisPosTracks, true, undefined, pelvis.position);

      if (moveWeight > 1e-4) {
        applyStrideAndTurnAdjustments(animator, blendSpeed, weights, moveWeight, turnRate, uGlobal);
      }
    }

    applyActionCueLayer(animator, actionCues, actor.id, time);
    const actionInfo = animator.lastActionInfo ?? null;

    group.userData.motionSpeed = motionSpeed;
    group.userData.runBlend = moveWeight;
    group.userData.gaitPhase = phase;
    group.userData.activeActionId = actionInfo?.id ?? null;
    group.userData.activeActionKind = actionInfo?.kind ?? null;
    group.userData.activeActionWeight = actionInfo?.weight ?? 0;
    group.userData.activeActionClipTime = actionInfo?.clipTime ?? 0;
    group.userData.activeActionPhase = actionInfo?.phase ?? null;
    group.userData.activeActionIsToucher = actionInfo?.isHeaderToucher ?? null;
  }
}

function disposeTexturedMaterial(material: THREE.Material) {
  const textured = material as THREE.Material & Record<string, unknown>;
  for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'alphaMap', 'emissiveMap']) {
    const texture = textured[key];
    if (texture && typeof (texture as THREE.Texture).dispose === 'function') {
      (texture as THREE.Texture).dispose();
    }
  }
  material.dispose();
}

export function disposePlayerTemplate(template: PlayerTemplate) {
  template.scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    materials.forEach(disposeTexturedMaterial);
  });
  for (const geometry of Object.values(template.clothing)) geometry?.dispose();
}

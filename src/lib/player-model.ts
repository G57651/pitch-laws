import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import {
  LOCOMOTION_ANCHORS,
  actorGaitPhase,
  actorLocomotionSpeed,
  actorMotionSpeed,
  PHYSICAL_PLAYER_HEIGHT_M,
  locomotionWeightsForSpeed,
  mapGaitPhaseToClip,
} from './player-motion';
import { resolveDiveDirection, tacticTeamColor, type TacticActionCue, type TacticActor } from './tactics';
import {
  ACTION_CLIP_INFO,
  actionPlaybackForParticipant,
  resolveActiveCueForPlayer,
} from './action-motion';

export const PLAYER_MODEL_URL = '/models/players/player-athlete.glb';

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

export interface PlayerKitPalette {
  shirt: string;
  shorts: string;
  socks: string;
  boots: string;
  /** 非守门员为空字符串，表示手部与皮肤同色。 */
  gloves: string;
  skin: string;
}

export interface PlayerTemplate {
  scene: THREE.Group;
  body: THREE.SkinnedMesh;
  /** 每个身体顶点唯一归属的外观区域（单网格顶点色方案，从几何上杜绝双层叠色与穿模）；可惰性计算。 */
  kitZones?: Uint8Array;
  baseVertexColors?: Float32Array;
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

const ZONE_SKIN = 0;
const ZONE_SHIRT = 1;
const ZONE_SHORTS = 2;
const ZONE_SOCKS = 3;
const ZONE_BOOTS = 4;
const ZONE_GLOVES = 5;

function classifyBoneGroup(boneName: string): 'hand' | 'foot' | 'calf' | 'thigh' | 'neckHead' | 'clav' | 'upperarm' | 'lowerarm' | 'torso' | null {
  if (/^(hand_|index_|middle_|ring_|pinky_|thumb_)/.test(boneName)) return 'hand';
  if (/^(foot_|ball_)/.test(boneName)) return 'foot';
  if (boneName.startsWith('calf_')) return 'calf';
  if (boneName.startsWith('thigh_')) return 'thigh';
  if (boneName.startsWith('neck_') || boneName === 'Head') return 'neckHead';
  if (boneName.startsWith('clavicle_')) return 'clav';
  if (boneName.startsWith('upperarm_')) return 'upperarm';
  if (boneName.startsWith('lowerarm_')) return 'lowerarm';
  if (boneName === 'pelvis' || boneName.startsWith('spine_')) return 'torso';
  return null;
}

/**
 * 基于骨骼蒙皮权重与静止解剖坐标为每个身体顶点计算唯一球衣区域。
 * 顶点只被着色一次，不生成任何膨胀外层壳或领口拼片，因此弯腰、屈膝、摆臂、侧扑都不会出现双层叠色或皮肤戳破衣片。
 */
function computeBodyKitZones(
  geometry: THREE.BufferGeometry,
  boneNames: string[],
  _bindLocalByBone: Map<string, THREE.Vector3>,
): Uint8Array {
  const pos = geometry.getAttribute('position');
  const si = geometry.getAttribute('skinIndex');
  const sw = geometry.getAttribute('skinWeight');
  const count = pos.count;
  const zones = new Uint8Array(count);
  const keys = ['hand', 'foot', 'calf', 'thigh', 'neckHead', 'clav', 'upperarm', 'lowerarm', 'torso'] as const;
  const w = new Float64Array(keys.length);

  for (let i = 0; i < count; i += 1) {
    w.fill(0);
    for (let k = 0; k < 4; k += 1) {
      const weight = k === 0 ? sw.getX(i) : k === 1 ? sw.getY(i) : k === 2 ? sw.getZ(i) : sw.getW(i);
      if (weight <= 1e-5) continue;
      const bn = boneNames[k === 0 ? si.getX(i) : k === 1 ? si.getY(i) : k === 2 ? si.getZ(i) : si.getW(i)] ?? '';
      const group = classifyBoneGroup(bn);
      if (group) w[keys.indexOf(group)] += weight;
    }
    const [, footW, calfW, thighW, , , uaW, laW] = w;
    const x = pos.getX(i), y = pos.getY(i);
    const ax = Math.abs(x);

    // 以下切点全部落在身体顶点环之间的空隙正中，保证水平环线干净连续：
    // 1. 头颅、颈部全部纯肤色（颈线起点 1.516，肩顶结束 1.508，切点 1.512）。
    if (y >= 1.512) { zones[i] = ZONE_SKIN; continue; }
    // 2. 手腕与整只手：腕口环间空隙 0.652–0.706，取切点 0.679（手套色或肤色唯一归属）。
    if (y > 1.2 && ax >= 0.679) { zones[i] = ZONE_GLOVES; continue; }
    // 3. 上臂固定短袖袖口：袖环切点 0.365（0.345–0.384 空隙正中），肘与下臂为肤色。
    if (ax > 0.15 && y > 1.24 && (uaW + laW) > 0.28) {
      zones[i] = ax <= 0.365 ? ZONE_SHIRT : ZONE_SKIN;
      continue;
    }
    // 4. 下腿球鞋（切点 0.099 在 0.090 与 0.108 环间空隙）。
    if (y < 0.099 || footW > 0.5) { zones[i] = ZONE_BOOTS; continue; }
    // 5. 球袜（切点 0.34 在 0.324 与 0.357 环间空隙）。
    if (y < 0.34 && (calfW > 0.2 || ax < 0.22)) { zones[i] = ZONE_SOCKS; continue; }
    // 6. 裸露大腿/膝盖肤色段（切点 0.622 在 0.570 与 0.674 环间空隙，以上归短裤）。
    if (y < 0.622 && (thighW + calfW > 0.2 || ax < 0.23)) { zones[i] = ZONE_SKIN; continue; }
    // 7. 短裤段（切点 0.975 在 0.970 与 0.980 环间空隙；裤腰以下为短裤，包含裤脚环 0.679）。
    if (y < 0.975 && (thighW > 0.15 || ax < 0.23)) { zones[i] = ZONE_SHORTS; continue; }
    // 8. 其余躯干与肩胸全部为球衣色。
    zones[i] = ZONE_SHIRT;
  }
  return zones;
}

const SKIN_TINTS = ['#ffffff', '#f1d0b8', '#c18f6d', '#9d7052'] as const;
const HAIR_TINTS = ['#ffffff', '#a38a72', '#5c493b', '#2a211b'] as const;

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

  const boneNames = body.skeleton.bones.map((b) => b.name);
  const bindLocalByBone = new Map<string, THREE.Vector3>();
  body.updateMatrixWorld(true);
  for (const bone of body.skeleton.bones) {
    const worldP = bone.getWorldPosition(new THREE.Vector3());
    bindLocalByBone.set(bone.name, body.worldToLocal(worldP));
  }
  const kitZones = computeBodyKitZones(body.geometry, boneNames, bindLocalByBone);
  const colorAttr = body.geometry.getAttribute('color');
  const vCount0 = body.geometry.getAttribute('position').count;
  const baseVertexColors = new Float32Array(vCount0 * 3);
  for (let i = 0; i < vCount0; i += 1) {
    baseVertexColors[i * 3] = colorAttr ? colorAttr.getX(i) : 1;
    baseVertexColors[i * 3 + 1] = colorAttr ? colorAttr.getY(i) : 1;
    baseVertexColors[i * 3 + 2] = colorAttr ? colorAttr.getZ(i) : 1;
  }

  return { scene, body, kitZones, baseVertexColors, animations: gltf.animations };
}

const KIT_GEOMETRY_CACHE = new WeakMap<PlayerTemplate, Map<string, THREE.BufferGeometry>>();
const LAZY_KIT_DATA_CACHE = new WeakMap<PlayerTemplate, { kitZones: Uint8Array; baseVertexColors: Float32Array }>();

function ensureKitZoneData(template: PlayerTemplate): { kitZones: Uint8Array; baseVertexColors: Float32Array } {
  if (template.kitZones && template.baseVertexColors) {
    return { kitZones: template.kitZones, baseVertexColors: template.baseVertexColors };
  }
  const cached = LAZY_KIT_DATA_CACHE.get(template);
  if (cached) return cached;
  const body = template.body ?? findSkinnedBody(template.scene)!;
  body.skeleton.pose();
  body.updateMatrixWorld(true);
  const parentObj = body.parent ?? template.scene;
  parentObj.updateMatrixWorld(true);
  const invParent = parentObj.matrixWorld.clone().invert();
  const bindLocalByBone = new Map<string, THREE.Vector3>();
  const boneNames = body.skeleton.bones.map((b) => b.name);
  for (const bone of body.skeleton.bones) {
    const worldP = bone.getWorldPosition(new THREE.Vector3()).applyMatrix4(invParent);
    bindLocalByBone.set(bone.name, body.worldToLocal(worldP));
  }
  const kitZones = computeBodyKitZones(body.geometry, boneNames, bindLocalByBone);
  const colorAttr = body.geometry.getAttribute('color');
  const vCount = body.geometry.getAttribute('position').count;
  const baseVertexColors = colorAttr ? new Float32Array(vCount * 3) : new Float32Array(vCount * 3).fill(1);
  if (colorAttr) {
    for (let i = 0; i < vCount; i += 1) {
      baseVertexColors[i * 3] = colorAttr.getX(i);
      baseVertexColors[i * 3 + 1] = colorAttr.getY(i);
      baseVertexColors[i * 3 + 2] = colorAttr.getZ(i);
    }
  }
  const result = { kitZones, baseVertexColors };
  LAZY_KIT_DATA_CACHE.set(template, result);
  return result;
}

/** 生成（并缓存）某套配色的单表面球衣几何：所有非颜色属性与原身体蒙皮共享，只有颜色缓冲独立。 */
function kitGeometryForPalette(template: PlayerTemplate, palette: PlayerKitPalette): THREE.BufferGeometry {
  let cache = KIT_GEOMETRY_CACHE.get(template);
  if (!cache) {
    cache = new Map();
    KIT_GEOMETRY_CACHE.set(template, cache);
  }
  const key = `${palette.shirt}|${palette.shorts}|${palette.socks}|${palette.boots}|${palette.gloves}|${palette.skin}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const srcBody = template.body ?? findSkinnedBody(template.scene)!;
  const src = srcBody.geometry;
  const { kitZones, baseVertexColors } = ensureKitZoneData(template);
  const geo = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv', 'skinIndex', 'skinWeight']) {
    const attr = src.getAttribute(name);
    if (attr) geo.setAttribute(name, attr);
  }
  const index = src.getIndex();
  if (index) geo.setIndex(index);

  const count = kitZones.length;
  const colors = new Float32Array(count * 3);
  const cShirt = new THREE.Color(palette.shirt);
  const cShorts = new THREE.Color(palette.shorts);
  const cSocks = new THREE.Color(palette.socks);
  const cBoots = new THREE.Color(palette.boots);
  const cGloves = palette.gloves ? new THREE.Color(palette.gloves) : null;
    // 皮肤固定自然暖肤色（底模 COLOR_0 在皮肤区为纯白 1,1,1，直接乘阳光会惨白）
  const cSkin = new THREE.Color('#C88E6A');
  const base = baseVertexColors;
  const hasBase = base.length >= count * 3;

  for (let i = 0; i < count; i += 1) {
    const z = kitZones[i];
    let r = cSkin.r, g = cSkin.g, b = cSkin.b;
    if (z === ZONE_SHIRT) { r = cShirt.r; g = cShirt.g; b = cShirt.b; }
    else if (z === ZONE_SHORTS) { r = cShorts.r; g = cShorts.g; b = cShorts.b; }
    else if (z === ZONE_SOCKS) { r = cSocks.r; g = cSocks.g; b = cSocks.b; }
    else if (z === ZONE_BOOTS) { r = cBoots.r; g = cBoots.g; b = cBoots.b; }
    else if (z === ZONE_GLOVES && cGloves) { r = cGloves.r; g = cGloves.g; b = cGloves.b; }
    if (z === ZONE_SKIN || (z === ZONE_GLOVES && !cGloves)) {
      // 保留原底模细微明暗/唇色信息，仅叠加肤色 tint。
      const mr = hasBase ? base[i * 3] : 1;
      const mg = hasBase ? base[i * 3 + 1] : 1;
      const mb = hasBase ? base[i * 3 + 2] : 1;
      r *= mr; g *= mg; b *= mb;
    }
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (src.boundingBox) geo.boundingBox = src.boundingBox.clone();
  if (src.boundingSphere) geo.boundingSphere = src.boundingSphere.clone();
  geo.userData.shared = true;
  geo.userData.kitKey = key;
  cache.set(key, geo);
  return geo;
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

export function createPlayerModel(
  actor: TacticActor,
  scale: number,
  template: PlayerTemplate,
): { root: THREE.Group; animator: PlayerAnimator } {
  const root = new THREE.Group();
  const visual = cloneSkeleton(template.scene) as THREE.Group;
  const isGoalkeeper = actor.kind === 'player' && actor.isGoalkeeper === true;
  const seed = hashSeed(`${actor.id}:${actor.number}`);
  const skinTintHex = SKIN_TINTS[seed % SKIN_TINTS.length];
  const hairTints = HAIR_TINTS;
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
          // 肤色与全部球衣配色统一写入顶点色缓冲，材质本色保持纯白避免二次相乘变暗。
          standard.color.set('#ffffff');
          standard.vertexColors = true;
          // 移除原底模皮肤贴图（胸腹 UV 画的是肤色，会把黄色球衣顶点色调成肉色），
          // 统一由干净的顶点色表现球衣、短裤、球袜、球靴、手套与肤色；眼/眉为独立网格不受影响。
          if (standard.map) {
            standard.map = null;
            standard.needsUpdate = true;
          }
          standard.roughness = 0.76;
          standard.metalness = 0;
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

  // 单表面顶点色球衣：身体蒙皮网格本身就是球衣/短裤/球袜/球靴/手套/肤色，绝不叠加第二层 Kit 壳或领口拼片。
  const teamColor = tacticTeamColor(actor.team);
  const kitPalette: PlayerKitPalette = {
    shirt: isGoalkeeper ? GOALKEEPER_KIT.shirt : teamColor,
    shorts: isGoalkeeper ? GOALKEEPER_KIT.shorts : '#17251f',
    socks: isGoalkeeper ? GOALKEEPER_KIT.socks : teamColor,
    boots: '#0a131a',
    gloves: isGoalkeeper ? GOALKEEPER_KIT.gloves : '',
    skin: skinTintHex,
  };
  resolvedBody.geometry = kitGeometryForPalette(template, kitPalette);
  resolvedBody.name = 'Player_SingleSurface_Body';
  resolvedBody.userData.kitPart = 'body-kit';
  root.userData.kitPalette = { ...kitPalette };
  root.userData.singleSurfaceKit = true;

  root.add(visual);
  root.updateMatrixWorld(true);
  root.userData.kitRole = isGoalkeeper ? 'goalkeeper' : 'outfield';
  return { root, animator: createPlayerAnimator(root, visual, template.animations, scale) };
}


const ACTION_Q_SCRATCH: THREE.Quaternion[] = [];
const ACTION_POS_SCRATCH = new THREE.Vector3();
const BZ_Q_A = new THREE.Quaternion();
const BZ_Q_B = new THREE.Quaternion();
const FLOOR_POS_TMP = new THREE.Vector3();
const FLOOR_Q_TMP = new THREE.Quaternion();
const FLOOR_UP_LOCAL = new THREE.Vector3();


function applyActionCueLayer(animator: PlayerAnimator, actor: TacticActor, cues: TacticActionCue[] | undefined, time: number): void {
  animator.visual.rotation.y = 0;
  if (!cues || cues.length === 0 || !animator.actionBones.length || !animator.actionClips) {
    animator.lastActionInfo = null;
    return;
  }
  const cue = resolveActiveCueForPlayer(cues, actor.id, time);
  const diveDir = cue && cue.kind === 'goalkeeper-dive' ? resolveDiveDirection(actor, cue) : null;
  const playback = cue ? actionPlaybackForParticipant(cue, actor.id, time, diveDir?.side) : null;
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
  if (diveDir) {
    // 扑救目标世界向量对齐：按动作权重 w 平滑偏转模型本体（不动外层根节点轨迹），接触时刻 w=1 时手套精准指向目标方向。
    animator.visual.rotation.y = diveDir.yawOffsetRad * w;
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


    }

    animator.visual.rotation.y = 0;
    applyActionCueLayer(animator, actor, actionCues, time);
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
  const cache = KIT_GEOMETRY_CACHE.get(template);
  if (cache) {
    for (const geo of cache.values()) geo.dispose();
    cache.clear();
    KIT_GEOMETRY_CACHE.delete(template);
  }
}

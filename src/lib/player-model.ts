import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import {
  actorGaitPhase,
  actorMotionSpeed,
  actorTurnRate,
  gaitPoseForSpeed,
  type GaitPoseParameters,
} from './player-motion';
import { tacticTeamColor, type TacticActor } from './tactics';

export const PLAYER_MODEL_URL = '/models/players/player-athlete.glb';

type BaseKitPiece = 'shirt' | 'shorts' | 'socks' | 'boots';
type KitPiece = BaseKitPiece | 'gloves' | 'collar';
type AxisName = 'x' | 'y' | 'z';
type RotationSpec = [AxisName, number];

interface BonePose {
  bone: THREE.Bone;
  restLocal: THREE.Quaternion;
  restModelQ: THREE.Quaternion;
}

export interface PlayerTemplate {
  scene: THREE.Group;
  body: THREE.SkinnedMesh;
  clothing: Record<KitPiece, THREE.BufferGeometry | null>;
}

export interface PlayerAnimator {
  modelRoot: THREE.Group;
  bones: Map<string, BonePose>;
  restLocalByUuid: Map<string, THREE.Quaternion>;
  jointOrder: string[];
  restDirections: Map<string, THREE.Vector3>;
  basePosition: THREE.Vector3;
  bobAmplitude: number;
  unitScale: number;
  tokenScale: number;
}

export const GOALKEEPER_KIT = {
  shirt: '#6D3DF5',
  shorts: '#241B46',
  socks: '#5A30D8',
  gloves: '#E4F75A',
} as const;

const BODY_HEIGHT = 1.79;
const WORLD_X = new THREE.Vector3(1, 0, 0);
const WORLD_Y = new THREE.Vector3(0, 1, 0);
const WORLD_Z = new THREE.Vector3(0, 0, 1);
const AXIS_VECTORS: Record<AxisName, THREE.Vector3> = { x: WORLD_X, y: WORLD_Y, z: WORLD_Z };

const POSE_BONE_NAMES = [
  'pelvis',
  'spine_01',
  'spine_02',
  'spine_03',
  'neck_01',
  'Head',
  'upperarm_l',
  'upperarm_r',
  'lowerarm_l',
  'lowerarm_r',
  'hand_l',
  'hand_r',
  'thigh_l',
  'thigh_r',
  'calf_l',
  'calf_r',
  'foot_l',
  'foot_r',
  'ball_l',
  'ball_r',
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

  return { scene, body, clothing };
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

function hierarchyDepth(object: THREE.Object3D, stopAt: THREE.Object3D): number {
  let depth = 0;
  let current: THREE.Object3D | null = object;
  while (current && current !== stopAt) {
    depth += 1;
    current = current.parent;
  }
  return depth;
}

function createPlayerAnimator(
  modelRoot: THREE.Group,
  visual: THREE.Object3D,
  targetHeight: number,
  tokenScale: number,
): PlayerAnimator {
  modelRoot.updateMatrixWorld(true);
  const rootWorldPosition = modelRoot.getWorldPosition(new THREE.Vector3());
  const rootWorldQuaternion = modelRoot.getWorldQuaternion(new THREE.Quaternion());
  const rootWorldInverse = rootWorldQuaternion.clone().invert();

  const bones = new Map<string, BonePose>();
  for (const name of POSE_BONE_NAMES) {
    const bone = findBone(visual, name);
    if (!bone) continue;
    const boneWorldQuaternion = bone.getWorldQuaternion(new THREE.Quaternion());
    bones.set(name, {
      bone,
      restLocal: bone.quaternion.clone(),
      restModelQ: rootWorldInverse.clone().multiply(boneWorldQuaternion).normalize(),
    });
  }

  const modelPosition = (name: string): THREE.Vector3 | null => {
    const object = visual.getObjectByName(name);
    if (!object) return null;
    const world = object.getWorldPosition(new THREE.Vector3());
    return world.sub(rootWorldPosition).applyQuaternion(rootWorldInverse);
  };
  const directionBetween = (fromName: string, toName: string): THREE.Vector3 | undefined => {
    const from = modelPosition(fromName);
    const to = modelPosition(toName);
    if (!from || !to || from.distanceToSquared(to) < 1e-8) return undefined;
    return to.sub(from).normalize();
  };

  const restDirections = new Map<string, THREE.Vector3>();
  for (const [side, upper, lower, hand, thigh, calf, foot, ball] of [
    ['l', 'upperarm_l', 'lowerarm_l', 'hand_l', 'thigh_l', 'calf_l', 'foot_l', 'ball_l'],
    ['r', 'upperarm_r', 'lowerarm_r', 'hand_r', 'thigh_r', 'calf_r', 'foot_r', 'ball_r'],
  ] as const) {
    const upperDir = directionBetween(upper, lower);
    const foreDir = directionBetween(lower, hand);
    const thighDir = directionBetween(thigh, calf);
    const calfDir = directionBetween(calf, foot);
    const footDir = directionBetween(foot, ball);
    if (upperDir) restDirections.set(`upperarm_${side}`, upperDir);
    if (foreDir) restDirections.set(`lowerarm_${side}`, foreDir);
    if (thighDir) restDirections.set(`thigh_${side}`, thighDir);
    if (calfDir) restDirections.set(`calf_${side}`, calfDir);
    if (footDir) restDirections.set(`foot_${side}`, footDir);
  }

  const jointOrder = Array.from(bones.keys()).sort(
    (a, b) => hierarchyDepth(bones.get(a)!.bone, modelRoot) - hierarchyDepth(bones.get(b)!.bone, modelRoot),
  );

  return {
    modelRoot,
    bones,
    restLocalByUuid: new Map(Array.from(bones.values()).map((entry) => [entry.bone.uuid, entry.restLocal])),
    jointOrder,
    restDirections,
    basePosition: modelRoot.position.clone(),
    bobAmplitude: targetHeight * 0.03,
    unitScale: targetHeight / BODY_HEIGHT,
    tokenScale,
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
  const targetHeight = scale * 1.95 * heightScale;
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
    return { root, animator: createPlayerAnimator(root, visual, targetHeight, scale) };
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
  return { root, animator: createPlayerAnimator(root, visual, targetHeight, scale) };
}

/**
 * 纯数学姿态求解：不改动场景骨骼，返回各关节的局部四元数，便于站立/跑动两支平滑 slerp。
 */
function solvePose(
  animator: PlayerAnimator,
  compute: (api: {
    setLocal: (name: string, specs: RotationSpec[]) => void;
    setLimbDirection: (name: string, direction: THREE.Vector3) => void;
    modelQuaternion: (name: string) => THREE.Quaternion;
  }) => void,
): Map<string, THREE.Quaternion> {
  const overrides = new Map<string, THREE.Quaternion>();
  const memo = new Map<string, THREE.Quaternion>();
  const modelRoot = animator.modelRoot;

  const modelQuaternionForObject = (object: THREE.Object3D): THREE.Quaternion => {
    if (object === modelRoot || !object.parent) return new THREE.Quaternion();
    const cached = memo.get(object.uuid);
    if (cached) return cached.clone();
    const local = overrides.get(object.uuid) ?? animator.restLocalByUuid.get(object.uuid) ?? object.quaternion;
    const result = modelQuaternionForObject(object.parent).multiply(local).normalize();
    memo.set(object.uuid, result.clone());
    return result;
  };

  const api = {
    setLocal: (name: string, specs: RotationSpec[]) => {
      const entry = animator.bones.get(name);
      if (!entry) return;
      const parentQ = modelQuaternionForObject(entry.bone.parent ?? modelRoot);
      const follow = parentQ.clone().multiply(entry.restLocal);
      const delta = new THREE.Quaternion();
      for (const [axis, angle] of specs) {
        if (Math.abs(angle) < 1e-5) continue;
        delta.multiply(new THREE.Quaternion().setFromAxisAngle(AXIS_VECTORS[axis], angle));
      }
      const targetModel = delta.multiply(follow).normalize();
      const local = parentQ.invert().multiply(targetModel).normalize();
      overrides.set(entry.bone.uuid, local);
      memo.clear();
    },
    setLimbDirection: (name: string, direction: THREE.Vector3) => {
      const entry = animator.bones.get(name);
      const restDir = animator.restDirections.get(name);
      if (!entry || !restDir || direction.lengthSq() < 1e-8) return;
      const parentQ = modelQuaternionForObject(entry.bone.parent ?? modelRoot);
      const align = new THREE.Quaternion().setFromUnitVectors(restDir, direction.clone().normalize());
      const targetModel = align.multiply(entry.restModelQ).normalize();
      const local = parentQ.invert().multiply(targetModel).normalize();
      overrides.set(entry.bone.uuid, local);
      memo.clear();
    },
    modelQuaternion: (name: string) => {
      const entry = animator.bones.get(name);
      return entry ? modelQuaternionForObject(entry.bone) : new THREE.Quaternion();
    },
  };

  compute(api);

  const result = new Map<string, THREE.Quaternion>();
  for (const name of animator.jointOrder) {
    const entry = animator.bones.get(name)!;
    result.set(entry.bone.uuid, (overrides.get(entry.bone.uuid) ?? entry.restLocal).clone());
  }
  return result;
}

const wrapAngle = (value: number) => Math.atan2(Math.sin(value), Math.cos(value));

function idleBranch(animator: PlayerAnimator, time: number, isGoalkeeper: boolean, seed: number) {
  return solvePose(animator, ({ setLocal, setLimbDirection }) => {
    const breath = Math.sin(time * 1.8 + (seed % 7));
    const stanceAsymmetry = (((seed >> 3) % 100) / 100 - 0.5) * 0.04;
    if (isGoalkeeper) {
      setLocal('pelvis', [['x', 0.04], ['y', 0.02 * breath], ['z', 0.012 * breath]]);
      setLocal('spine_01', [['x', 0.06]]);
      setLocal('spine_02', [['x', 0.035], ['y', 0.025 * breath]]);
      setLocal('spine_03', [['x', 0.015]]);
      setLocal('neck_01', [['x', -0.06]]);
      setLocal('Head', [['x', -0.035]]);
    } else {
      setLocal('pelvis', [['x', 0.015], ['y', 0.015 * breath], ['z', 0.008 * breath]]);
      setLocal('spine_01', [['x', 0.018 + 0.006 * breath]]);
      setLocal('spine_02', [['x', 0.016 + 0.008 * breath], ['y', 0.012 * breath]]);
      setLocal('spine_03', [['x', 0.01]]);
      setLocal('neck_01', [['x', -0.025]]);
      setLocal('Head', [['x', -0.015]]);
    }

    for (const [side, sgn] of [['l', 1], ['r', -1]] as const) {
      const offset = side === 'l' ? stanceAsymmetry : -stanceAsymmetry;
      const hipAngle = isGoalkeeper ? 0.14 + offset : 0.025 + offset;
      const kneeFlex = isGoalkeeper ? 0.42 : 0.11 + Math.abs(offset);
      const thighDir = new THREE.Vector3(sgn * (isGoalkeeper ? 0.13 : 0.045), -1, Math.sin(hipAngle)).normalize();
      setLimbDirection(`thigh_${side}`, thighDir);
      const kneeAxis = new THREE.Vector3().crossVectors(WORLD_Z, thighDir).normalize();
      const calfDir = thighDir.clone().applyAxisAngle(kneeAxis, kneeFlex).normalize();
      setLimbDirection(`calf_${side}`, calfDir);
      const footRest = animator.restDirections.get(`foot_${side}`)!;
      const footDir = footRest ? footRest.clone().applyAxisAngle(WORLD_X, isGoalkeeper ? 0.04 : 0) : new THREE.Vector3(0, -0.2, 1);
      setLimbDirection(`foot_${side}`, footDir);

      const upperX = sgn * (isGoalkeeper ? 0.34 : 0.17);
      const upperZ = isGoalkeeper ? 0.06 : 0.02 + offset;
      const upperY = -Math.sqrt(Math.max(0.2, 1 - upperX * upperX - upperZ * upperZ));
      const upperDir = new THREE.Vector3(upperX, upperY, upperZ).normalize();
      setLimbDirection(`upperarm_${side}`, upperDir);
      const elbowFlex = isGoalkeeper ? 0.88 + 0.03 * breath : 0.3 + 0.02 * breath;
      const elbowAxis = new THREE.Vector3().crossVectors(upperDir, WORLD_Z).normalize();
      setLimbDirection(`lowerarm_${side}`, upperDir.clone().applyAxisAngle(elbowAxis, elbowFlex));
      setLocal(`hand_${side}`, [['x', isGoalkeeper ? -0.08 : -0.03]]);
    }
  });
}

function runBranch(
  animator: PlayerAnimator,
  phase: number,
  params: GaitPoseParameters,
  turnRate: number,
) {
  return solvePose(animator, ({ setLocal, setLimbDirection }) => {
    const s = Math.sin(phase);
    const u = wrapAngle(phase);
    const hipAmplitude = params.hipSwing;
    const shoulderYawTotal = params.shoulderYaw * s;
    const shoulderTurnQ = new THREE.Quaternion().setFromAxisAngle(WORLD_Y, shoulderYawTotal);
    const shoulderForward = WORLD_Z.clone().applyQuaternion(shoulderTurnQ).normalize();
    const headYaw = Math.max(-0.2, Math.min(0.2, -turnRate * 0.04));

    setLocal('pelvis', [['y', -params.pelvisYaw * s], ['z', 0.035 * s + params.turnLean * 0.7]]);
    setLocal('spine_01', [['x', params.torsoLean * 0.55], ['z', params.turnLean * 0.5]]);
    setLocal('spine_02', [['x', params.torsoLean * 0.45], ['y', shoulderYawTotal * 0.6]]);
    setLocal('spine_03', [['y', shoulderYawTotal * 0.4], ['z', params.turnLean * 0.3]]);
    setLocal('neck_01', [['x', -params.torsoLean * 0.58]]);
    setLocal('Head', [['x', -params.torsoLean * 0.35], ['y', headYaw]]);

    for (const [side, sgn] of [['l', 1], ['r', -1]] as const) {
      const legS = side === 'l' ? s : -s;
      const sidePhase = side === 'l' ? u : wrapAngle(phase + Math.PI);
      // 左臂与左腿反向：左腿前摆（legS>0）时左臂后摆（armAngle<0）。
      const armAngle = -params.armSwing * legS;
      const upperX = sgn * (0.21 + 0.03 * params.blend);
      const upperZ = Math.sin(armAngle);
      const upperY = -Math.sqrt(Math.max(0.2, 1 - upperX * upperX - upperZ * upperZ));
      const upperDir = new THREE.Vector3(upperX, upperY, upperZ).normalize().applyQuaternion(shoulderTurnQ);
      setLimbDirection(`upperarm_${side}`, upperDir);
      const elbowFlex = params.elbowBase + params.elbowSwing * Math.sin(armAngle);
      const elbowAxis = new THREE.Vector3().crossVectors(upperDir, shoulderForward).normalize();
      setLimbDirection(`lowerarm_${side}`, upperDir.clone().applyAxisAngle(elbowAxis, elbowFlex));
      setLocal(`hand_${side}`, [['x', -0.08]]);

      const hipAngle = hipAmplitude * legS;
      const thighDir = new THREE.Vector3(sgn * 0.025, -Math.cos(hipAngle), Math.sin(hipAngle)).normalize();
      setLimbDirection(`thigh_${side}`, thighDir);
      // 前摆恢复相屈膝抬脚，支撑相保持较小弯曲，落地缓冲后推进。
      const kneePulse = Math.pow(Math.max(0, Math.cos(sidePhase * 0.86)), 1.4);
      const kneeFlex = 0.2 + params.kneeSwing * kneePulse + 0.08 * Math.max(0, Math.cos(2 * phase));
      const kneeAxis = new THREE.Vector3().crossVectors(WORLD_Z, thighDir).normalize();
      setLimbDirection(`calf_${side}`, thighDir.clone().applyAxisAngle(kneeAxis, kneeFlex).normalize());

      // 踝关节：支撑相脚掌趋平，蹬地时跖屈，前摆时背屈避免脚尖拖地。
      const footPitch = 0.2 * Math.sin(sidePhase - 0.3) - 0.06 * Math.max(0, Math.cos(sidePhase * 0.86));
      const footRest = animator.restDirections.get(`foot_${side}`) ?? new THREE.Vector3(0, -0.39, 0.92);
      setLimbDirection(`foot_${side}`, footRest.clone().applyAxisAngle(WORLD_X, footPitch));
      setLocal(`ball_${side}`, [['x', 0.05 * Math.sin(sidePhase)]]);
    }
  });
}

export function updatePlayerAnimations(
  actors: TacticActor[],
  groups: Map<string, THREE.Group>,
  time: number,
) {
  for (const actor of actors) {
    if (actor.kind !== 'player') continue;
    const group = groups.get(actor.id);
    const animator = group?.userData.animator as PlayerAnimator | undefined;
    if (!group || !animator) continue;
    const tokenScale = animator.tokenScale;
    const speed = actorMotionSpeed(actor, time);
    const turnRate = actorTurnRate(actor, time);
    const phase = actorGaitPhase(actor, time, tokenScale);
    const params = gaitPoseForSpeed(speed, phase, tokenScale, turnRate);
    const isGoalkeeper = actor.isGoalkeeper === true;
    const seed = hashSeed(`${actor.id}:${actor.number}`);

    const idleLocal = idleBranch(animator, time, isGoalkeeper, seed);
    const runLocal = runBranch(animator, phase, params, turnRate);
    const weight = params.blend;

    for (const name of animator.jointOrder) {
      const entry = animator.bones.get(name)!;
      const from = idleLocal.get(entry.bone.uuid) ?? entry.restLocal;
      const to = runLocal.get(entry.bone.uuid) ?? entry.restLocal;
      entry.bone.quaternion.copy(from).slerp(to, weight).normalize();
    }

    // 重心起伏与周期相位同步，只使用场景时间；暂停或拖动时位置与姿态完全冻结。
    const bobWave = Math.cos(2 * (phase - Math.PI * 0.72));
    const verticalOffset = (-0.018 - 0.026 * bobWave) * animator.unitScale * weight;
    animator.modelRoot.position.set(
      animator.basePosition.x,
      animator.basePosition.y + verticalOffset,
      animator.basePosition.z,
    );
    group.userData.motionSpeed = speed;
    group.userData.runBlend = weight;
    group.userData.gaitPhase = phase;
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

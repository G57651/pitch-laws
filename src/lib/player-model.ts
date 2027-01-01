import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import { actorMotionSpeed, runBlendForSpeed, runCadenceForSpeed } from './player-motion';
import { tacticTeamColor, type TacticActor } from './tactics';

export const PLAYER_MODEL_URL = '/models/players/player-athlete.glb';

type KitPiece = 'shirt' | 'shorts' | 'socks' | 'boots';
type AxisName = 'x' | 'y' | 'z';

interface RotationSpec {
  axis: AxisName;
  angle: number;
}

interface BonePose {
  bone: THREE.Bone;
  restLocal: THREE.Quaternion;
  axes: Record<AxisName, THREE.Vector3>;
}

export interface PlayerTemplate {
  scene: THREE.Group;
  body: THREE.SkinnedMesh;
  clothing: Record<KitPiece, THREE.BufferGeometry | null>;
}

export interface PlayerAnimator {
  modelRoot: THREE.Group;
  bones: Map<string, BonePose>;
  bobAmplitude: number;
}

const BODY_HEIGHT = 1.79;
const WORLD_X = new THREE.Vector3(1, 0, 0);
const WORLD_Y = new THREE.Vector3(0, 1, 0);
const WORLD_Z = new THREE.Vector3(0, 0, 1);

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

  const clothing: PlayerTemplate['clothing'] = {
    shirt: extractClothingGeometry(
      body,
      (x, y) => {
        const absX = Math.abs(x);
        const torso = absX < 0.215 && y > 0.98 && y < 1.59;
        const sleeve = absX >= 0.18 && absX < 0.52 && y > 1.24 && y < 1.56;
        return torso || sleeve;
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

function createPlayerAnimator(
  modelRoot: THREE.Group,
  visual: THREE.Object3D,
  targetHeight: number,
): PlayerAnimator {
  modelRoot.updateMatrixWorld(true);
  const rootWorld = new THREE.Quaternion();
  modelRoot.getWorldQuaternion(rootWorld);
  const rootWorldInverse = rootWorld.clone().invert();
  const boneNames = [
    'upperarm_l',
    'upperarm_r',
    'lowerarm_l',
    'lowerarm_r',
    'thigh_l',
    'thigh_r',
    'calf_l',
    'calf_r',
    'spine_01',
    'spine_02',
    'spine_03',
    'neck_01',
    'Head',
  ];
  const bones = new Map<string, BonePose>();
  for (const name of boneNames) {
    const bone = findBone(visual, name);
    if (!bone) continue;
    const boneWorld = new THREE.Quaternion();
    bone.getWorldQuaternion(boneWorld);
    const restWorld = rootWorldInverse.clone().multiply(boneWorld);
    const restWorldInverse = restWorld.clone().invert();
    bones.set(name, {
      bone,
      restLocal: bone.quaternion.clone(),
      axes: {
        x: WORLD_X.clone().applyQuaternion(restWorldInverse).normalize(),
        y: WORLD_Y.clone().applyQuaternion(restWorldInverse).normalize(),
        z: WORLD_Z.clone().applyQuaternion(restWorldInverse).normalize(),
      },
    });
  }
  return {
    modelRoot,
    bones,
    bobAmplitude: targetHeight * 0.016,
  };
}

export function createPlayerModel(
  actor: TacticActor,
  scale: number,
  template: PlayerTemplate,
): { root: THREE.Group; animator: PlayerAnimator } {
  const root = new THREE.Group();
  const visual = cloneSkeleton(template.scene) as THREE.Group;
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
    return { root, animator: createPlayerAnimator(root, visual, targetHeight) };
  }

  const teamColor = tacticTeamColor(actor.team);
  const kitMaterials: Record<KitPiece, THREE.MeshStandardMaterial> = {
    shirt: new THREE.MeshStandardMaterial({ color: teamColor, roughness: 0.72, metalness: 0.01 }),
    shorts: new THREE.MeshStandardMaterial({ color: '#17251f', roughness: 0.78 }),
    socks: new THREE.MeshStandardMaterial({ color: teamColor, roughness: 0.8 }),
    boots: new THREE.MeshStandardMaterial({ color: '#0a131a', roughness: 0.42, metalness: 0.06 }),
  };
  const parent = resolvedBody.parent ?? visual;
  for (const piece of ['shirt', 'shorts', 'socks', 'boots'] as const) {
    const source = template.clothing[piece];
    if (!source) continue;
    const cloth = new THREE.SkinnedMesh(source, kitMaterials[piece]);
    cloth.name = `Kit_${piece}`;
    cloth.frustumCulled = false;
    cloth.castShadow = true;
    cloth.receiveShadow = true;
    cloth.bind(resolvedBody.skeleton, resolvedBody.bindMatrix);
    cloth.bindMatrixInverse.copy(resolvedBody.bindMatrixInverse);
    parent.add(cloth);
  }
  root.add(visual);
  root.updateMatrixWorld(true);
  return { root, animator: createPlayerAnimator(root, visual, targetHeight) };
}

function buildDelta(entry: BonePose, specs: RotationSpec[]): THREE.Quaternion {
  const delta = new THREE.Quaternion();
  for (const spec of specs) {
    if (Math.abs(spec.angle) < 0.0001) continue;
    delta.multiply(new THREE.Quaternion().setFromAxisAngle(entry.axes[spec.axis], spec.angle));
  }
  return delta;
}

function setBonePose(
  animator: PlayerAnimator,
  name: string,
  idle: RotationSpec[],
  run: RotationSpec[],
  weight: number,
) {
  const entry = animator.bones.get(name);
  if (!entry) return;
  const idleDelta = buildDelta(entry, idle);
  const runDelta = buildDelta(entry, run);
  const delta = idleDelta.slerp(runDelta, weight);
  entry.bone.quaternion.copy(entry.restLocal).multiply(delta);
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
    const speed = actorMotionSpeed(actor, time);
    const weight = runBlendForSpeed(speed);
    const phase = time * runCadenceForSpeed(speed) * Math.PI * 2;
    const stride = Math.sin(phase);
    const breath = (Math.sin(time * 1.8) + 1) / 2;
    const kneeLeft = 0.18 + 0.82 * Math.max(0, -stride);
    const kneeRight = 0.18 + 0.82 * Math.max(0, stride);

    setBonePose(
      animator,
      'upperarm_l',
      [{ axis: 'x', angle: 0.025 * breath }, { axis: 'z', angle: -1.18 }],
      [{ axis: 'x', angle: 0.62 * stride }, { axis: 'z', angle: -1.12 }],
      weight,
    );
    setBonePose(
      animator,
      'upperarm_r',
      [{ axis: 'x', angle: -0.025 * breath }, { axis: 'z', angle: 1.18 }],
      [{ axis: 'x', angle: -0.62 * stride }, { axis: 'z', angle: 1.12 }],
      weight,
    );
    setBonePose(
      animator,
      'lowerarm_l',
      [{ axis: 'y', angle: -0.24 - 0.02 * breath }],
      [{ axis: 'y', angle: -1.16 }],
      weight,
    );
    setBonePose(
      animator,
      'lowerarm_r',
      [{ axis: 'y', angle: 0.24 + 0.02 * breath }],
      [{ axis: 'y', angle: 1.16 }],
      weight,
    );
    setBonePose(
      animator,
      'thigh_l',
      [{ axis: 'x', angle: -0.03 }],
      [{ axis: 'x', angle: -0.68 * stride }],
      weight,
    );
    setBonePose(
      animator,
      'thigh_r',
      [{ axis: 'x', angle: -0.03 }],
      [{ axis: 'x', angle: 0.68 * stride }],
      weight,
    );
    setBonePose(animator, 'calf_l', [{ axis: 'x', angle: 0.08 }], [{ axis: 'x', angle: kneeLeft }], weight);
    setBonePose(animator, 'calf_r', [{ axis: 'x', angle: 0.08 }], [{ axis: 'x', angle: kneeRight }], weight);
    setBonePose(
      animator,
      'spine_01',
      [{ axis: 'x', angle: 0.015 + 0.008 * breath }],
      [{ axis: 'x', angle: 0.08 }],
      weight,
    );
    setBonePose(
      animator,
      'spine_02',
      [{ axis: 'x', angle: 0.02 + 0.01 * breath }],
      [{ axis: 'x', angle: 0.1 }],
      weight,
    );
    setBonePose(
      animator,
      'spine_03',
      [{ axis: 'y', angle: 0.015 * breath }],
      [{ axis: 'y', angle: -0.08 * stride }],
      weight,
    );
    setBonePose(animator, 'neck_01', [{ axis: 'x', angle: -0.01 }], [{ axis: 'x', angle: -0.08 }], weight);
    setBonePose(animator, 'Head', [{ axis: 'x', angle: -0.01 }], [{ axis: 'x', angle: -0.05 }], weight);

    animator.modelRoot.position.y =
      weight * (0.35 + Math.abs(Math.sin(phase)) * 0.65) * animator.bobAmplitude;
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

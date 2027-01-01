#!/usr/bin/env node
/**
 * Offline retarget & bake script for player locomotion clips.
 *
 * Source animation library: Quaternius Universal Animation Library (Standard free edition),
 * licensed under CC0 1.0 Universal (https://quaternius.com/packs/universalanimationlibrary.html).
 * Source Rigify bone names (DEF-*) are retargeted to the project's Quaternius Universal Base
 * Characters skeleton (player-athlete.glb) by applying each source bone's world-space rotation
 * delta relative its T-pose rest orientation to the target T-pose rest orientation.
 *
 * Usage:
 *   node scripts/bake-player-locomotion.mjs --source /path/to/AnimationLibrary.glb --target public/models/players/player-athlete.glb
 *
 * Only animation tracks (local bone quaternions + pelvis local translation) are appended to the
 * target GLB. Meshes, skins, materials and texture bytes are preserved untouched.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

globalThis.self ??= globalThis;
globalThis.ProgressEvent ??= class ProgressEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
};

const SAMPLES_PER_SECOND = 30;

const MAIN_BONE_PAIRS = [
  ['DEF-hips', 'pelvis'],
  ['DEF-spine.001', 'spine_01'],
  ['DEF-spine.002', 'spine_02'],
  ['DEF-spine.003', 'spine_03'],
  ['DEF-neck', 'neck_01'],
  ['DEF-head', 'Head'],
  ['DEF-shoulder.L', 'clavicle_l'],
  ['DEF-upper_arm.L', 'upperarm_l'],
  ['DEF-forearm.L', 'lowerarm_l'],
  ['DEF-hand.L', 'hand_l'],
  ['DEF-shoulder.R', 'clavicle_r'],
  ['DEF-upper_arm.R', 'upperarm_r'],
  ['DEF-forearm.R', 'lowerarm_r'],
  ['DEF-hand.R', 'hand_r'],
  ['DEF-thigh.L', 'thigh_l'],
  ['DEF-shin.L', 'calf_l'],
  ['DEF-foot.L', 'foot_l'],
  ['DEF-toe.L', 'ball_l'],
  ['DEF-thigh.R', 'thigh_r'],
  ['DEF-shin.R', 'calf_r'],
  ['DEF-foot.R', 'foot_r'],
  ['DEF-toe.R', 'ball_r'],
];

const FINGER_SEGMENTS = [
  ['f_index', 'index'],
  ['f_middle', 'middle'],
  ['f_ring', 'ring'],
  ['f_pinky', 'pinky'],
  ['thumb', 'thumb'],
];

function fingerPairs() {
  const result = [];
  for (const [srcPrefix, tgtPrefix] of FINGER_SEGMENTS) {
    for (const [srcSide, tgtSide] of [['L', 'l'], ['R', 'r']]) {
      for (const segment of ['01', '02', '03']) {
        result.push([`DEF-${srcPrefix}.${segment}.${srcSide}`, `${tgtPrefix}_${segment}_${tgtSide}`]);
      }
    }
  }
  return result;
}

const LOCOMOTION_SOURCES = [
  { sourceName: 'Idle_Loop', bakedName: 'Idle_Loop' },
  { sourceName: 'Walk_Loop', bakedName: 'Walk_Loop' },
  { sourceName: 'Jog_Fwd_Loop', bakedName: 'Jog_Fwd_Loop' },
  { sourceName: 'Sprint_Loop', bakedName: 'Sprint_Loop' },
];

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function parseArgs() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  return {
    source: argValue('--source'),
    target: argValue('--target') ?? path.join(root, 'public', 'models', 'players', 'player-athlete.glb'),
    write: !process.argv.includes('--dry-run'),
  };
}

function readGlbChunks(filePath) {
  const buffer = fs.readFileSync(filePath);
  if (buffer.readUInt32LE(0) !== 0x46546c67) throw new Error(`${filePath} 不是有效 GLB`);
  const jsonLength = buffer.readUInt32LE(12);
  const json = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8'));
  const binHeaderOffset = 20 + jsonLength;
  const binLength = buffer.readUInt32LE(binHeaderOffset);
  const bin = buffer.subarray(binHeaderOffset + 8, binHeaderOffset + 8 + binLength);
  return { json, bin };
}

function writeGlb(json, binBuffer, outputPath) {
  const jsonRaw = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPadded = Buffer.concat([jsonRaw, Buffer.alloc((4 - (jsonRaw.length % 4)) % 4, 0x20)]);
  const binPadded = Buffer.concat([binBuffer, Buffer.alloc((4 - (binBuffer.length % 4)) % 4, 0)]);
  const totalLength = 12 + 8 + jsonPadded.length + 8 + binPadded.length;
  const out = Buffer.alloc(totalLength);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLength, 8);
  out.writeUInt32LE(jsonPadded.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonPadded.copy(out, 20);
  const binHeader = 20 + jsonPadded.length;
  out.writeUInt32LE(binPadded.length, binHeader);
  out.writeUInt32LE(0x004e4942, binHeader + 4);
  binPadded.copy(out, binHeader + 8);
  if (outputPath) fs.writeFileSync(outputPath, out);
  return out.length;
}

function buildHierarchy(json) {
  const objects = (json.nodes ?? []).map((node) => {
    const object = new THREE.Object3D();
    object.name = node.name ?? '';
    if (node.translation) object.position.fromArray(node.translation);
    if (node.rotation) object.quaternion.fromArray(node.rotation);
    if (node.scale) object.scale.fromArray(node.scale);
    return object;
  });
  const roots = [];
  json.nodes?.forEach((node, index) => {
    for (const child of node.children ?? []) {
      objects[index].add(objects[child]);
    }
  });
  const sceneIndices = json.scenes?.[0]?.nodes ?? objects.map((_, i) => i);
  const scene = new THREE.Group();
  scene.name = 'BakedHierarchyRoot';
  for (const index of sceneIndices) {
    if (objects[index].parent) objects[index].parent.remove(objects[index]);
    scene.add(objects[index]);
  }
  roots.push(scene);
  scene.updateMatrixWorld(true);
  return scene;
}

function relativeModelQuaternion(scene, object) {
  const chain = [];
  let current = object;
  while (current && current !== scene) {
    chain.push(current);
    current = current.parent;
  }
  const q = new THREE.Quaternion();
  for (let i = chain.length - 1; i >= 0; i -= 1) q.multiply(chain[i].quaternion);
  return q.normalize();
}

function modelPosition(scene, object) {
  scene.updateMatrixWorld(true);
  const pos = object.getWorldPosition(new THREE.Vector3());
  const rootPos = scene.getWorldPosition(new THREE.Vector3());
  return pos.sub(rootPos);
}

function modelMatrixWithoutTranslationScale(scene, object) {
  return new THREE.Matrix4().compose(
    modelPosition(scene, object),
    relativeModelQuaternion(scene, object),
    new THREE.Vector3(1, 1, 1),
  );
}

async function loadSourceScene(sourceBuffer) {
  // Strip optional textures/material texture slots only for offline Node evaluation.
  const jsonLength = sourceBuffer.readUInt32LE(12);
  const json = JSON.parse(sourceBuffer.subarray(20, 20 + jsonLength).toString('utf8'));
  if ((json.images ?? []).length === 0) {
    const ab = sourceBuffer.buffer.slice(sourceBuffer.byteOffset, sourceBuffer.byteOffset + sourceBuffer.byteLength);
    return new GLTFLoader().parseAsync(ab, '');
  }
  delete json.images;
  delete json.textures;
  delete json.samplers;
  json.materials = (json.materials ?? []).map(() => ({ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } }));
  const jsRaw = Buffer.from(JSON.stringify(json), 'utf8');
  const js = Buffer.concat([jsRaw, Buffer.alloc((4 - (jsRaw.length % 4)) % 4, 0x20)]);
  const rest = sourceBuffer.subarray(20 + jsonLength);
  const merged = Buffer.alloc(20 + js.length + rest.length);
  merged.writeUInt32LE(0x46546c67, 0);
  merged.writeUInt32LE(2, 4);
  merged.writeUInt32LE(merged.length, 8);
  merged.writeUInt32LE(js.length, 12);
  merged.writeUInt32LE(0x4e4f534a, 16);
  js.copy(merged, 20);
  rest.copy(merged, 20 + js.length);
  const ab = merged.buffer.slice(merged.byteOffset, merged.byteOffset + merged.byteLength);
  return new GLTFLoader().parseAsync(ab, '');
}

function mainSourceIndex(pairs) {
  return pairs.map(([srcName, tgtName]) => ({
    srcName: THREE.PropertyBinding.sanitizeNodeName(srcName),
    tgtName,
  }));
}

async function bake() {
  const { source, target, write } = parseArgs();
  if (!source || !fs.existsSync(source)) {
    throw new Error('请通过 --source 指定 CC0 UAL 源动画 .glb（内含 Idle_Loop / Walk_Loop / Jog_Fwd_Loop / Sprint_Loop）路径');
  }
  const { json: targetJson, bin: targetBin } = readGlbChunks(target);
  const targetSkeletonScene = buildHierarchy(targetJson);
  const srcGltf = await loadSourceScene(fs.readFileSync(source));
  const sourceScene = srcGltf.scene;
  sourceScene.updateMatrixWorld(true);

  const allPairs = mainSourceIndex([...MAIN_BONE_PAIRS, ...fingerPairs()]);
  const pairs = [];
  for (const { srcName, tgtName } of allPairs) {
    const so = sourceScene.getObjectByName(srcName);
    const to = targetSkeletonScene.getObjectByName(tgtName);
    if (!so || !to) {
      if (!srcName.startsWith('DEF-f_') && !srcName.startsWith('DEF-thumb')) {
        throw new Error(`骨骼缺失: ${srcName} -> ${tgtName}`);
      }
      continue;
    }
    pairs.push({ srcName, tgtName, so, to });
  }

  const depth = (o) => {
    let n = 0;
    let p = o;
    while (p && p !== targetSkeletonScene) {
      n += 1;
      p = p.parent;
    }
    return n;
  };
  pairs.sort((a, b) => depth(a.to) - depth(b.to));

  for (const entry of pairs) {
    entry.sourceRestModelQ = relativeModelQuaternion(sourceScene, entry.so).clone();
    entry.targetRestModelQ = relativeModelQuaternion(targetSkeletonScene, entry.to).clone();
    entry.targetRestLocalPos = entry.to.position.clone();
  }

  const sourceHips = sourceScene.getObjectByName('DEF-hips');
  const targetPelvis = targetSkeletonScene.getObjectByName('pelvis');
  if (!sourceHips || !targetPelvis) throw new Error('找不到 hips/pelvis');
  const sourceHipsRestPos = modelPosition(sourceScene, sourceHips);
  const targetPelvisRestPos = modelPosition(targetSkeletonScene, targetPelvis);
  const hipHeightRatio = targetPelvisRestPos.y / sourceHipsRestPos.y;
  const pelvisParentModelMatrix = modelMatrixWithoutTranslationScale(targetSkeletonScene, targetPelvis.parent);
  const pelvisParentInv = pelvisParentModelMatrix.clone().invert();

  // Rest node index by exact glTF name for channel targets.
  const nodeIndexByName = new Map();
  (targetJson.nodes ?? []).forEach((node, index) => {
    if (node.name) nodeIndexByName.set(node.name, index);
  });

  const newBinParts = [Buffer.from(targetBin)];
  let binLength = targetBin.length;
  const newBufferViews = [];
  const newAccessors = [];
  targetJson.bufferViews ??= [];
  targetJson.accessors ??= [];
  targetJson.animations ??= [];

  const pushFloatAccessor = (floatArray, type, minMax = false) => {
    const bytes = Buffer.from(floatArray.buffer, floatArray.byteOffset, floatArray.byteLength);
    const offset = binLength;
    newBinParts.push(bytes);
    binLength += bytes.length;
    const viewIndex = targetJson.bufferViews.length + newBufferViews.length;
    const view = { buffer: 0, byteOffset: offset, byteLength: bytes.length };
    newBufferViews.push(view);
    const accessor = { bufferView: viewIndex, componentType: 5126, count: floatArray.length / (type === 'VEC4' ? 4 : type === 'VEC3' ? 3 : 1), type };
    if (minMax) {
      const itemSize = type === 'VEC4' ? 4 : type === 'VEC3' ? 3 : 1;
      const min = Array(itemSize).fill(Infinity);
      const max = Array(itemSize).fill(-Infinity);
      for (let i = 0; i < floatArray.length; i += itemSize) {
        for (let k = 0; k < itemSize; k += 1) {
          min[k] = Math.min(min[k], floatArray[i + k]);
          max[k] = Math.max(max[k], floatArray[i + k]);
        }
      }
      accessor.min = min;
      accessor.max = max;
    }
    const accessorIndex = targetJson.accessors.length + newAccessors.length;
    newAccessors.push(accessor);
    return accessorIndex;
  };

  const localQuatMap = new Map();
  const clipSummaries = [];
  for (const { sourceName, bakedName } of LOCOMOTION_SOURCES) {
    const clip = srcGltf.animations.find((item) => item.name === sourceName);
    if (!clip) throw new Error(`源库缺少片段 ${sourceName}`);
    const duration = clip.duration;
    const intervals = Math.max(8, Math.round(duration * SAMPLES_PER_SECOND));
    const sampleCount = intervals + 1;
    const times = new Float32Array(sampleCount);
    for (let i = 0; i <= intervals; i += 1) times[i] = (i / intervals) * duration;
    times[intervals] = duration;

    const mixer = new THREE.AnimationMixer(sourceScene);
    const action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopRepeat, Infinity).setEffectiveWeight(1).play();

    const quatValues = new Map(pairs.map((p) => [p.tgtName, new Float32Array(sampleCount * 4)]));
    const pelvisPos = new Float32Array(sampleCount * 3);

    for (let i = 0; i <= intervals; i += 1) {
      // Use exact cycle wrap value at endpoint for seamless loop closure.
      const t = i === intervals ? 0 : (i / intervals) * duration;
      action.time = t % duration;
      mixer.update(0);
      sourceScene.updateMatrixWorld(true);

      localQuatMap.clear();
      for (const entry of pairs) {
        const qsModel = relativeModelQuaternion(sourceScene, entry.so);
        const deltaWorld = qsModel.clone().multiply(entry.sourceRestModelQ.clone().invert()).normalize();
        const desiredModelQ = deltaWorld.multiply(entry.targetRestModelQ).normalize();
        // Compute parent model quaternion from localQuatMap recursively.
        const chain = [];
        let p = entry.to.parent;
        while (p && p !== targetSkeletonScene) {
          chain.push(p);
          p = p.parent;
        }
        const parentQ = new THREE.Quaternion();
        for (let k = chain.length - 1; k >= 0; k -= 1) {
          parentQ.multiply(localQuatMap.get(chain[k].uuid) ?? chain[k].quaternion);
        }
        const localQ = parentQ.invert().multiply(desiredModelQ).normalize();
        // Keep quaternion neighborhood continuity in each track.
        const prevArr = quatValues.get(entry.tgtName);
        if (i > 0) {
          const prev = new THREE.Quaternion().fromArray(prevArr, (i - 1) * 4);
          if (prev.dot(localQ) < 0) localQ.set(-localQ.x, -localQ.y, -localQ.z, -localQ.w);
        }
        localQ.toArray(prevArr, i * 4);
        localQuatMap.set(entry.to.uuid, localQ);
      }

      // Pelvis translation: preserve vertical bounce scaled by hip height, subtle lateral sway, zero root motion drift.
      const hipsModelPos = modelPosition(sourceScene, sourceHips);
      const deltaModel = hipsModelPos.clone().sub(sourceHipsRestPos);
      const desiredPelvisModelPos = new THREE.Vector3(
        targetPelvisRestPos.x + deltaModel.x * 0.9,
        targetPelvisRestPos.y + deltaModel.y * hipHeightRatio,
        targetPelvisRestPos.z + deltaModel.z * 0.5,
      );
      const pelvisLocal = desiredPelvisModelPos.applyMatrix4(pelvisParentInv);
      // Ensure first and last frame match exactly.
      const idx = i * 3;
      pelvisPos[idx] = pelvisLocal.x;
      pelvisPos[idx + 1] = pelvisLocal.y;
      pelvisPos[idx + 2] = pelvisLocal.z;
    }

    // Exact loop closure on first frame and pelvis.
    for (const p of pairs) {
      const arr = quatValues.get(p.tgtName);
      const first = new THREE.Quaternion().fromArray(arr, 0);
      first.toArray(arr, intervals * 4);
    }
    pelvisPos.copyWithin(intervals * 3, 0, 3);

    const inputAccessor = pushFloatAccessor(times, 'SCALAR', true);
    const samplers = [];
    const channels = [];
    for (const p of pairs) {
      const outAcc = pushFloatAccessor(quatValues.get(p.tgtName), 'VEC4');
      const nodeIdx = nodeIndexByName.get(p.tgtName);
      if (nodeIdx === undefined) throw new Error(`目标节点不存在 ${p.tgtName}`);
      samplers.push({ input: inputAccessor, output: outAcc, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: nodeIdx, path: 'rotation' } });
    }
    const posAcc = pushFloatAccessor(pelvisPos, 'VEC3');
    samplers.push({ input: inputAccessor, output: posAcc, interpolation: 'LINEAR' });
    channels.push({ sampler: samplers.length - 1, target: { node: nodeIndexByName.get('pelvis'), path: 'translation' } });

    targetJson.animations.push({ name: bakedName, samplers, channels });
    clipSummaries.push({ name: bakedName, duration: Number(duration.toFixed(4)), intervals, tracks: channels.length, pairs: pairs.length });
  }

  // Append new bufferViews and accessors to JSON arrays now that offsets/indices were reserved.
  targetJson.bufferViews.push(...newBufferViews);
  targetJson.accessors.push(...newAccessors);
  const fullBin = Buffer.concat(newBinParts);
  targetJson.buffers[0].byteLength = fullBin.length;

  const sizeBytes = writeGlb(targetJson, fullBin, write ? target : undefined);
  console.log(JSON.stringify({ write, sizeBytes, hipHeightRatio: Number(hipHeightRatio.toFixed(4)), trackPairs: pairs.length, clips: clipSummaries }, null, 2));
}

bake().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

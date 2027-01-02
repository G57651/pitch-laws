#!/usr/bin/env node
/**
 * Extract CC0 Universal Animation Library (UAL) reference poses retargeted to the project's
 * Quaternius skeleton for offline staged goalkeeper-dive baking.
 *
 * Source: Quaternius Universal Animation Library (Standard free edition), CC0 1.0 Universal.
 * Origin file: AnimationLibrary.glb (from CC0 mirror https://github.com/norio/vrm-game-starter/blob/main/src/assets/AnimationLibrary.glb).
 * Only local bone rotations (22 main action bones) and scaled pelvis positions are retained in JSON.
 *
 * Usage:
 *   node scripts/extract-ual-dive-reference.mjs --source /path/to/AnimationLibrary.glb --target public/models/players/player-athlete.glb
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

globalThis.self ??= globalThis;
globalThis.ProgressEvent ??= class ProgressEvent {
  constructor(type, init = {}) { this.type = type; Object.assign(this, init); }
};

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

const ACTION_BONE_NAMES = MAIN_BONE_PAIRS.map(([, tgt]) => tgt);

const PROBE_CLIPS = [
  { name: 'Idle_Loop', times: [0] },
  { name: 'Crouch_Idle_Loop', times: [0, 0.25, 0.5, 0.75] },
  { name: 'Jump_Start', fractions: [0, 0.12, 0.2, 0.26, 0.34, 0.45, 0.6, 0.8] },
  { name: 'Jump_Land', fractions: [0, 0.08, 0.16, 0.25, 0.4, 0.6, 0.85] },
  { name: 'Roll', fractions: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9] },
  { name: 'Punch_Cross', fractions: [0, 0.12, 0.22, 0.3, 0.38, 0.48, 0.65, 0.85] },
  { name: 'Punch_Jab', fractions: [0, 0.15, 0.25, 0.35, 0.5, 0.8] },
  { name: 'Swim_Fwd_Loop', fractions: [0, 0.2, 0.4, 0.6, 0.8] },
];

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function readGlbChunks(filePath) {
  const buffer = fs.readFileSync(filePath);
  const jsonLength = buffer.readUInt32LE(12);
  const json = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8'));
  const binHeaderOffset = 20 + jsonLength;
  const binLength = buffer.readUInt32LE(binHeaderOffset);
  const bin = buffer.subarray(binHeaderOffset + 8, binHeaderOffset + 8 + binLength);
  return { json, bin };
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
  json.nodes?.forEach((node, index) => {
    for (const child of node.children ?? []) objects[index].add(objects[child]);
  });
  const scene = new THREE.Group();
  scene.name = 'RetargetRoot';
  for (const index of json.scenes?.[0]?.nodes ?? objects.map((_, i) => i)) {
    if (objects[index].parent) objects[index].parent.remove(objects[index]);
    scene.add(objects[index]);
  }
  scene.updateMatrixWorld(true);
  return scene;
}

function relativeModelQuaternion(scene, object) {
  const chain = [];
  let cur = object;
  while (cur && cur !== scene) { chain.push(cur); cur = cur.parent; }
  const q = new THREE.Quaternion();
  for (let i = chain.length - 1; i >= 0; i -= 1) q.multiply(chain[i].quaternion);
  return q.normalize();
}

function modelPosition(scene, object) {
  scene.updateMatrixWorld(true);
  return object.getWorldPosition(new THREE.Vector3()).sub(scene.getWorldPosition(new THREE.Vector3()));
}

async function loadSourceScene(sourceBuffer) {
  const jsonLength = sourceBuffer.readUInt32LE(12);
  const json = JSON.parse(sourceBuffer.subarray(20, 20 + jsonLength).toString('utf8'));
  if ((json.images ?? []).length > 0) {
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
  const ab = sourceBuffer.buffer.slice(sourceBuffer.byteOffset, sourceBuffer.byteOffset + sourceBuffer.byteLength);
  return new GLTFLoader().parseAsync(ab, '');
}

const round4 = (x) => Math.round(x * 10000) / 10000;

async function main() {
  const sourcePath = argValue('--source') ?? '/tmp/ual-probe-1.glb';
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const targetPath = argValue('--target') ?? path.join(rootDir, 'public', 'models', 'players', 'player-athlete.glb');
  const outPath = argValue('--out') ?? path.join(rootDir, 'scripts', 'data', 'ual-dive-reference.json');

  const { json: targetJson } = readGlbChunks(targetPath);
  const targetScene = buildHierarchy(targetJson);
  const srcGltf = await loadSourceScene(fs.readFileSync(sourcePath));
  const sourceScene = srcGltf.scene;
  sourceScene.updateMatrixWorld(true);

  const pairs = [];
  for (const [srcName, tgtName] of MAIN_BONE_PAIRS) {
    const so = sourceScene.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(srcName));
    const to = targetScene.getObjectByName(tgtName);
    if (!so || !to) throw new Error(`缺少骨骼映射 ${srcName} -> ${tgtName}`);
    pairs.push({ so, to, srcName, tgtName });
  }
  const depth = (o) => { let n = 0, p = o; while (p && p !== targetScene) { n += 1; p = p.parent; } return n; };
  pairs.sort((a, b) => depth(a.to) - depth(b.to));
  for (const e of pairs) {
    e.sourceRestModelQ = relativeModelQuaternion(sourceScene, e.so).clone();
    e.targetRestModelQ = relativeModelQuaternion(targetScene, e.to).clone();
  }
  const sourceHips = sourceScene.getObjectByName(THREE.PropertyBinding.sanitizeNodeName('DEF-hips'));
  const targetPelvis = targetScene.getObjectByName('pelvis');
  const sourceHipsRestPos = modelPosition(sourceScene, sourceHips);
  const targetPelvisRestPos = modelPosition(targetScene, targetPelvis);
  const hipHeightRatio = targetPelvisRestPos.y / sourceHipsRestPos.y;
  const pelvisParentInv = new THREE.Matrix4().compose(
    modelPosition(targetScene, targetPelvis.parent),
    relativeModelQuaternion(targetScene, targetPelvis.parent),
    new THREE.Vector3(1, 1, 1),
  ).invert();

  const output = {
    license: 'CC0 1.0 Universal',
    source: 'Quaternius Universal Animation Library (Standard free edition)',
    sourceUrl: 'https://quaternius.com/packs/universalanimationlibrary.html',
    retargeting: 'World rotation delta relative T-pose rest (per-bone), pelvis height scaled by target/source hip height; local bone quaternions + pelvis local position for 22 main bones',
    bones: ACTION_BONE_NAMES,
    clips: {},
  };

  for (const spec of PROBE_CLIPS) {
    const clip = srcGltf.animations.find((c) => c.name === spec.name);
    if (!clip) throw new Error(`UAL 缺少片段 ${spec.name}`);
    const times = spec.times ?? spec.fractions.map((f) => Number((f * clip.duration).toFixed(4)));
    const mixer = new THREE.AnimationMixer(sourceScene);
    const action = mixer.clipAction(clip);
    action.setLoop(THREE.LoopRepeat, Infinity).setEffectiveWeight(1).play();

    const frames = [];
    for (const tRaw of times) {
      const t = Math.min(Math.max(0, tRaw), clip.duration - 1e-4);
      action.time = t % clip.duration;
      mixer.update(0);
      sourceScene.updateMatrixWorld(true);
      const quats = {};
      const localQuatMap = new Map();
      for (const e of pairs) {
        const qsModel = relativeModelQuaternion(sourceScene, e.so);
        const deltaWorld = qsModel.clone().multiply(e.sourceRestModelQ.clone().invert()).normalize();
        const desiredModelQ = deltaWorld.multiply(e.targetRestModelQ).normalize();
        const chain = [];
        let p = e.to.parent;
        while (p && p !== targetScene) { chain.push(p); p = p.parent; }
        const parentQ = new THREE.Quaternion();
        for (let k = chain.length - 1; k >= 0; k -= 1) parentQ.multiply(localQuatMap.get(chain[k].uuid) ?? chain[k].quaternion);
        const localQ = parentQ.invert().multiply(desiredModelQ).normalize();
        quats[e.tgtName] = [round4(localQ.x), round4(localQ.y), round4(localQ.z), round4(localQ.w)];
        localQuatMap.set(e.to.uuid, localQ);
      }
      // Apply to target scene to inspect physical positions:
      for (const bName of ACTION_BONE_NAMES) {
        const to = targetScene.getObjectByName(bName);
        to.quaternion.fromArray(quats[bName]);
      }
      const hipsDelta = modelPosition(sourceScene, sourceHips).clone().sub(sourceHipsRestPos);
      const pelvisModelPos = new THREE.Vector3(
        targetPelvisRestPos.x + hipsDelta.x * 0.85,
        targetPelvisRestPos.y + hipsDelta.y * hipHeightRatio,
        targetPelvisRestPos.z + hipsDelta.z * 0.6,
      );
      targetPelvis.position.copy(pelvisModelPos.applyMatrix4(pelvisParentInv));
      targetScene.updateMatrixWorld(true);

      const bp = (n) => targetScene.getObjectByName(n).getWorldPosition(new THREE.Vector3()).toArray().map(round4);
      frames.push({
        t: round4(t),
        u: round4(t / clip.duration),
        pelvisPos: pelvisModelPos.toArray().map(round4),
        quats,
        probe: {
          pelvisY: bp('pelvis')[1],
          handL: bp('hand_l'), handR: bp('hand_r'),
          footL: bp('foot_l'), footR: bp('foot_r'),
          head: bp('Head'),
        },
      });
    }
    output.clips[spec.name] = { sourceDuration: round4(clip.duration), frames };
    // Console summary:
    console.log(`\n=== ${spec.name} (dur ${clip.duration.toFixed(2)}s) ===`);
    for (const f of frames) {
      const p = f.probe;
      console.log(`u=${f.u.toFixed(2)} pelY=${p.pelvisY.toFixed(2)} H_L=(${p.handL.map((v) => v.toFixed(2)).join(',')}) H_R=(${p.handR.map((v) => v.toFixed(2)).join(',')}) F_L_y=${p.footL[1].toFixed(2)} F_R_y=${p.footR[1].toFixed(2)}`);
    }
  }

  fs.writeFileSync(outPath, JSON.stringify(output));
  console.log(`\nSaved ${outPath} (${fs.statSync(outPath).size.toLocaleString('en-US')} bytes)`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });

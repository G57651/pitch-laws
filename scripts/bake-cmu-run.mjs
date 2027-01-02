#!/usr/bin/env node
/**
 * Bake CMU professional running mocap (Carnegie Mellon University, free for commercial & research use)
 * into Jog_Fwd_Loop and Sprint_Loop of public/models/players/player-athlete.glb.
 *
 * Sources (CMU Graphics Lab Motion Capture Database, mocap.cs.cmu.edu):
 * - Jog_Fwd_Loop   <- 35_17.bvh frames 12..101  (run/jog, symmetric sagittal arm swing, ~94 deg swing knee peak)
 * - Sprint_Loop    <- 35_24.bvh frames 18..106  (run, ~110-118 deg swing knee peak)
 * Walk_Loop (100STYLE CC BY 4.0) and Idle_Loop / action clips (Quaternius CC0 1.0) are left untouched.
 *
 * Offline extraction stores self-contained source windows into scripts/data/locomotion-cmu-run-cycles.json
 * so subsequent re-bakes do not need network access or /tmp files:
 *   node scripts/bake-cmu-run.mjs --extract-from /path/to/cmu/data
 *   node scripts/bake-cmu-run.mjs
 *
 * Retargeting:
 * - Target reference = target GLB bind pose (T-pose), source reference = CMU BVH frame 0 (T-pose).
 * - Clavicles follow the target Idle_Loop t=0 local quaternion (no artificial collar twist).
 * - Update strictly in hierarchy depth order (parents before children) so every local quaternion is
 *   computed against the already-updated parent world rotation.
 * - Linear drift removal for loop closure spreads seam delta uniformly across all samples.
 * - Pelvis vertical motion = source natural vertical excursion * leg-length ratio + one constant ground bias.
 *   NO procedural knee cushioning, NO pelvis bounce/compression layer, NO torso sway layer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { parseBvh, makeSourceEvaluator, makeCanonicalSourceCmu, computeCmuStandingRef, createRigRetargeter } from './mocap-retarget-core.mjs';
import { compactAllResources } from './bake-player-kits.mjs';

function writeGlb(json, binBuffer, outputPath) {
  const jsonRaw = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPadded = Buffer.concat([jsonRaw, Buffer.alloc((4 - (jsonRaw.length % 4)) % 4, 0x20)]);
  const binPadded = Buffer.concat([binBuffer, Buffer.alloc((4 - (binBuffer.length % 4)) % 4, 0)]);
  const total = 12 + 8 + jsonPadded.length + 8 + binPadded.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonPadded.length, 12); out.writeUInt32LE(0x4e4f534a, 16);
  jsonPadded.copy(out, 20);
  const bo = 20 + jsonPadded.length;
  out.writeUInt32LE(binPadded.length, bo); out.writeUInt32LE(0x004e4942, bo + 4);
  binPadded.copy(out, bo + 8);
  fs.writeFileSync(outputPath, out);
  return out.length;
}


globalThis.self ??= globalThis;
globalThis.ProgressEvent ??= class { constructor(t, i) { this.type = t; Object.assign(this, i); } };

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const DATA_PATH = path.join(here, 'data', 'locomotion-cmu-run-cycles.json');
const UNIT_SCALE = 0.07; // CMU BVH unit -> meters (produces ~1.07m leg length)

const ROT_KEYS = [
  'pelvis',
];
const CMU_SRC_JOINTS = ['Hips', 'Spine', 'Spine1', 'Neck', 'Neck1', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'LeftHandIndex1', 'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand', 'RightHandIndex1', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase', 'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase'];

function packWindow(bvhPath, i0, i1) {
  const b = parseBvh(bvhPath);
  const getC = makeCanonicalSourceCmu(b, UNIT_SCALE);
  const count = i1 - i0 + 1;
  const nR = CMU_SRC_JOINTS.length, nP = CMU_SRC_JOINTS.length;
  const rotBuf = new Float32Array(count * nR * 4), posBuf = new Float32Array(count * nP * 3);
  const hipBuf = new Float32Array(count), pelQBuf = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const c = getC(i0 + i);
    CMU_SRC_JOINTS.forEach((k, ki) => {
      c.rot.get(k).toArray(rotBuf, (i * nR + ki) * 4);
      c.pos.get(k).toArray(posBuf, (i * nP + ki) * 3);
    });
    hipBuf[i] = c.hipWorldY;
    c.pelUprightQ.toArray(pelQBuf, i * 4);
  }
  // Head End site offset relative to head in head local frame for tip direction:
  const c0 = getC(i0);
  const headLocalEnd = c0.pos.get('Head__End').clone().sub(c0.pos.get('Head')).applyQuaternion(c0.rot.get('Head').clone().invert()).toArray();
  return {
    sourceFile: path.basename(bvhPath), i0, i1, startIdx: i0, endIdx: i1, ftime: b.ftime,
    rotKeys: CMU_SRC_JOINTS, posKeys: CMU_SRC_JOINTS,
    rot: Buffer.from(rotBuf.buffer).toString('base64'),
    pos: Buffer.from(posBuf.buffer).toString('base64'),
    hipY: Buffer.from(hipBuf.buffer).toString('base64'),
    pelQ: Buffer.from(pelQBuf.buffer).toString('base64'),
    headLocalEnd,
  };
}

function serializeStandRef(ref) {
  const nR = CMU_SRC_JOINTS.length;
  const rotBuf = new Float32Array(nR * 4), posBuf = new Float32Array(nR * 3);
  CMU_SRC_JOINTS.forEach((k, ki) => {
    ref.rot.get(k).toArray(rotBuf, ki * 4);
    ref.pos.get(k).toArray(posBuf, ki * 3);
  });
  return {
    rotKeys: CMU_SRC_JOINTS, posKeys: CMU_SRC_JOINTS,
    rot: Buffer.from(rotBuf.buffer).toString('base64'),
    pos: Buffer.from(posBuf.buffer).toString('base64'),
    legLen: ref.legLen, hipWorldYMean: ref.hipWorldYMean,
  };
}

function unpackStandRef(s) {
  const rb = Buffer.from(s.rot, 'base64'), pb = Buffer.from(s.pos, 'base64');
  const ra = new Float32Array(rb.buffer, rb.byteOffset, rb.byteLength / 4);
  const pa = new Float32Array(pb.buffer, pb.byteOffset, pb.byteLength / 4);
  const rot = new Map(), pos = new Map();
  s.rotKeys.forEach((k, i) => rot.set(k, new THREE.Quaternion().fromArray(ra, i * 4)));
  s.posKeys.forEach((k, i) => pos.set(k, new THREE.Vector3().fromArray(pa, i * 3)));
  return { rot, pos, legLen: s.legLen, hipWorldYMean: s.hipWorldYMean };
}

function makeWindowSampler(win) {
  const rb = Buffer.from(win.rot, 'base64'), pb = Buffer.from(win.pos, 'base64');
  const hb = Buffer.from(win.hipY, 'base64'), qb = Buffer.from(win.pelQ, 'base64');
  const ra = new Float32Array(rb.buffer, rb.byteOffset, rb.byteLength / 4);
  const pa = new Float32Array(pb.buffer, pb.byteOffset, pb.byteLength / 4);
  const ha = new Float32Array(hb.buffer, hb.byteOffset, hb.byteLength / 4);
  const qa = new Float32Array(qb.buffer, qb.byteOffset, qb.byteLength / 4);
  const nr = win.rotKeys.length, np = win.posKeys.length;
  const count = win.endIdx - win.startIdx + 1;
  const headEndLocal = new THREE.Vector3().fromArray(win.headLocalEnd);
  const at = (i) => {
    const idx = Math.max(0, Math.min(count - 1, i));
    const pos = new Map(), rot = new Map();
    for (let k = 0; k < nr; k++) rot.set(win.rotKeys[k], new THREE.Quaternion().fromArray(ra, (idx * nr + k) * 4));
    for (let k = 0; k < np; k++) pos.set(win.posKeys[k], new THREE.Vector3().fromArray(pa, (idx * np + k) * 3));
    pos.set('Head__End', headEndLocal.clone().applyQuaternion(rot.get('Head')).add(pos.get('Head')));
    return { pos, rot, hipWorldY: ha[idx], pelUprightQ: new THREE.Quaternion().fromArray(qa, idx * 4) };
  };
  return (fGlobal) => {
    const f = Math.max(0, Math.min(count - 1.000001, fGlobal - win.startIdx));
    const i0 = Math.floor(f), t = f - i0;
    const a = at(i0), b = at(Math.min(count - 1, i0 + 1));
    const pos = new Map(), rot = new Map();
    for (const [k, va] of a.pos) pos.set(k, va.clone().lerp(b.pos.get(k), t));
    for (const [k, qa0] of a.rot) {
      const qb0 = b.rot.get(k).clone();
      if (qa0.dot(qb0) < 0) qb0.set(-qb0.x, -qb0.y, -qb0.z, -qb0.w);
      rot.set(k, qa0.clone().slerp(qb0, t).normalize());
    }
    return { pos, rot, hipWorldY: THREE.MathUtils.lerp(a.hipWorldY, b.hipWorldY, t), pelUprightQ: a.pelUprightQ.clone().slerp(b.pelUprightQ, t).normalize() };
  };
}

export function extractCmuData(cmuDataDir) {
  const jogPath = path.join(cmuDataDir, '035', '35_17.bvh');
  const sprPath = path.join(cmuDataDir, '035', '35_24.bvh');
  const b = parseBvh(jogPath);
  const ref = computeCmuStandingRef(b, 0, UNIT_SCALE);
  const data = {
    license: 'CMU Graphics Lab Motion Capture Database — free for research and commercial projects worldwide (mocap.cs.cmu.edu). BVH conversion by Bruce Hahne (cgspeed.com), freely usable.',
    attribution: 'The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217.',
    sourceRepo: 'https://github.com/una-dinosauria/cmu-mocap',
    unitScale: UNIT_SCALE,
    standingRef: serializeStandRef(ref),
    sampleCounts: { Jog_Fwd_Loop: 32, Sprint_Loop: 32 },
    windows: {
      Jog_Fwd_Loop: packWindow(jogPath, 12, 101),
      Sprint_Loop: packWindow(sprPath, 18, 106),
    },
  };
  fs.writeFileSync(DATA_PATH, JSON.stringify(data));
  return data;
}

export async function bakeCmuRun(targetPath = path.join(ROOT, 'public', 'models', 'players', 'player-athlete.glb')) {
  const srcData = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
  const buf = fs.readFileSync(targetPath);
  const jsonLen = buf.readUInt32LE(12);
  const fullJson = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const bin = buf.subarray(20 + jsonLen + 8, 20 + jsonLen + 8 + fullJson.buffers[0].byteLength);
  fullJson.buffers[0].byteLength = bin.length;
  const origJsonCopy = structuredClone(fullJson);

  // Stripped GLB for headless GLTFLoader (avoids texture decode hang in Node):
  const loadJson = structuredClone(fullJson);
  delete loadJson.textures; delete loadJson.images; delete loadJson.samplers;
  delete loadJson.extensionsUsed; delete loadJson.extensionsRequired;
  loadJson.materials = (loadJson.materials || []).map(() => ({ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } }));
  const tmpLoadPath = '/tmp/_bake_cmu_load_tmp.glb';
  writeGlb(loadJson, bin, tmpLoadPath);
  const lb = fs.readFileSync(tmpLoadPath);
  fs.unlinkSync(tmpLoadPath);
  const gltf = await new GLTFLoader().parseAsync(lb.buffer.slice(lb.byteOffset, lb.byteOffset + lb.byteLength), '');
  const scene = gltf.scene;
  const pel = scene.getObjectByName('pelvis');

  // Target bind pose (T-pose) is the current scene node pose — record it before retargeting.
  const json = origJsonCopy;
  const walkAnim = json.animations.find((a) => a.name === 'Walk_Loop');
  const origRotNodeNames = walkAnim.channels.filter((c) => c.target.path === 'rotation').map((c) => json.nodes[c.target.node].name);
  const animTargets = new Set([...origRotNodeNames, 'pelvis']);
  const targetRefBones = new Map();
  scene.traverse((o) => { if (animTargets.has(o.name)) targetRefBones.set(o.name, o); });

  // Idle_Loop t=0 local clavicle quaternions on a separate clone to keep main scene at bind pose:
  const sceneIdle = scene.clone(true);
  // Must map bones on cloned hierarchy — use direct track sampling for clavicles from Idle_Loop instead:
  const idleClip = gltf.animations.find((c) => c.name === 'Idle_Loop');
  function sampleLocalQ(clip, boneName, t) {
    const tr = clip.tracks.find((x) => x.name === `${boneName}.quaternion`);
    if (!tr) return scene.getObjectByName(boneName).quaternion.clone();
    const { times, values } = tr;
    let i = 0; while (i < times.length - 2 && t > times[i + 1]) i++;
    const a = Math.max(0, Math.min(1, (t - times[i]) / Math.max(1e-8, times[i + 1] - times[i])));
    return new THREE.Quaternion().fromArray(values, i * 4).normalize().slerp(new THREE.Quaternion().fromArray(values, (i + 1) * 4).normalize(), a).normalize();
  }
  const lockedClav = new Map([
    ['clavicle_l', sampleLocalQ(idleClip, 'clavicle_l', 0)],
    ['clavicle_r', sampleLocalQ(idleClip, 'clavicle_r', 0)],
    // Wrists stay in relaxed Idle orientation relative to forearm (human jogging wrist stays relaxed, avoids end-effector roll jitter):
    ['hand_l', sampleLocalQ(idleClip, 'hand_l', 0)],
    ['hand_r', sampleLocalQ(idleClip, 'hand_r', 0)],
  ]);
  void sceneIdle;

  const srcStandRef = unpackStandRef(srcData.standingRef);
  const retargeter = createRigRetargeter({ scene, targetRefBones, srcStandRef, rigProfile: 'cmu' });

  const extraParts = [];
  let extraLen = 0;
  const pushAccessor = (ta, compType, type, normalized = false) => {
    const pad = (4 - (extraLen % 4)) % 4;
    if (pad) { extraParts.push(Buffer.alloc(pad)); extraLen += pad; }
    const bytes = Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength);
    const viewIdx = json.bufferViews.length;
    json.bufferViews.push({ buffer: 0, byteOffset: bin.length + extraLen, byteLength: bytes.length });
    extraParts.push(bytes); extraLen += bytes.length;
    const itemSize = type === 'SCALAR' ? 1 : (type === 'VEC3' ? 3 : 4);
    const acc = { bufferView: viewIdx, componentType: compType, count: ta.length / itemSize, type };
    if (normalized) acc.normalized = true;
    if (compType === 5126 && type === 'SCALAR') { acc.min = [ta[0]]; acc.max = [ta[ta.length - 1]]; }
    json.accessors.push(acc);
    return json.accessors.length - 1;
  };

  const boneNamesOrdered = [...targetRefBones.keys()];
  const mp = (n) => scene.getObjectByName(n).getWorldPosition(new THREE.Vector3());
  const summaries = {};
  const identQ = new THREE.Quaternion(0, 0, 0, 1);

  for (const clipName of ['Jog_Fwd_Loop', 'Sprint_Loop']) {
    const win = srcData.windows[clipName];
    const M = srcData.sampleCounts[clipName];
    const samp = makeWindowSampler(win);
    const dur = (win.i1 - win.i0) * win.ftime;
    const canonAt = (k) => samp(win.i0 + (k / M) * (win.i1 - win.i0));

    let bias = 0;
    for (let iter = 0; iter < 3; iter++) {
      const ballHs = [];
      for (let k = 0; k < M; k++) {
        retargeter.retarget(canonAt(k), bias, lockedClav);
        ballHs.push(mp('ball_l').y, mp('ball_r').y);
      }
      ballHs.sort((a, b) => a - b);
      bias += (0.010 - ballHs[Math.floor(ballHs.length * 0.10)]);
    }

    const rawQ = boneNamesOrdered.map(() => []), rawP = [];
    for (let k = 0; k <= M; k++) {
      const r = retargeter.retarget(canonAt(k), bias, lockedClav);
      boneNamesOrdered.forEach((bn, bi) => rawQ[bi].push(r.get(bn).q.clone().normalize()));
      rawP.push(r.get('pelvis').p.clone());
    }

    const qSeries = boneNamesOrdered.map(() => []), pPelSeries = [];
    boneNamesOrdered.forEach((_, bi) => {
      const e = rawQ[bi][M].clone().invert().multiply(rawQ[bi][0]).normalize();
      const corr = [];
      for (let k = 0; k <= M; k++) corr.push(identQ.clone().slerp(e, k / M).normalize());
      for (let k = 0; k <= M; k++) {
        const q = rawQ[bi][k].clone().multiply(corr[k]).normalize();
        if (qSeries[bi].length) {
          const pq = qSeries[bi][qSeries[bi].length - 1];
          if (pq.dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        }
        qSeries[bi].push(q);
      }
    });
    const dpPel = rawP[0].clone().sub(rawP[M]);
    for (let k = 0; k <= M; k++) pPelSeries.push(rawP[k].clone().addScaledVector(dpPel, k / M));

    // Diagnostics & native stride from stance ankle backswing:
    const kLs = [], kRs = [], ballLs = [], ballRs = [], relFootZL = [], pelYs = [], headYs = [], leans = [];
    for (let k = 0; k <= M; k++) {
      for (const [bi, bn] of boneNamesOrdered.entries()) scene.getObjectByName(bn).quaternion.copy(qSeries[bi][k]);
      pel.position.copy(pPelSeries[k]);
      scene.updateMatrixWorld(true);
      const kneeA = (s) => { const h = mp('thigh_' + s), kn = mp('calf_' + s), f = mp('foot_' + s); return THREE.MathUtils.radToDeg(kn.clone().sub(h).normalize().angleTo(f.clone().sub(kn).normalize())); };
      kLs.push(kneeA('l')); kRs.push(kneeA('r'));
      ballLs.push(mp('ball_l').y); ballRs.push(mp('ball_r').y);
      relFootZL.push(mp('foot_l').z - mp('pelvis').z);
      pelYs.push(mp('pelvis').y); headYs.push(mp('Head').y); leans.push(mp('neck_01').z - mp('pelvis').z);
    }
    // Native stride: average backward displacement of left ankle during its stance half / stance time * full period.
    let stBack = 0, stTime = 0;
    const halfStart = 0, halfEnd = Math.max(2, Math.floor(M * 0.32));
    stBack = relFootZL[halfStart] - relFootZL[halfEnd];
    stTime = (halfEnd - halfStart) * (dur / M);
    const vBack = Math.max(0.5, stBack / Math.max(1e-4, stTime));
    const nativeStride = Number((vBack * dur).toFixed(3));

    const timesF32 = new Float32Array(M + 1);
    for (let k = 0; k <= M; k++) timesF32[k] = Number(((k / M) * dur).toFixed(7));
    timesF32[M] = Number(dur.toFixed(7));
    const timeAcc = pushAccessor(timesF32, 5126, 'SCALAR');

    const rotByBone = new Map();
    boneNamesOrdered.forEach((bn, bi) => rotByBone.set(bn, qSeries[bi]));
    // Build channels for the FULL locomotion bone set (identical across all 4 clips):
    const nodeIndexByName = new Map(json.nodes.map((n, idx) => [n.name, idx]));
    const channels = [], samplers = [];
    for (const bn of boneNamesOrdered) {
      const nodeIdx = nodeIndexByName.get(bn);
      if (nodeIdx === undefined) continue;
      if (bn === 'pelvis') {
        const valsP = new Float32Array((M + 1) * 3);
        for (let k = 0; k <= M; k++) { valsP[k * 3] = pPelSeries[k].x; valsP[k * 3 + 1] = pPelSeries[k].y; valsP[k * 3 + 2] = pPelSeries[k].z; }
        const posAcc = pushAccessor(valsP, 5126, 'VEC3', false);
        samplers.push({ input: timeAcc, output: posAcc, interpolation: 'LINEAR' });
        channels.push({ sampler: samplers.length - 1, target: { node: nodeIdx, path: 'translation' } });
      }
      const qs = rotByBone.get(bn);
      if (!qs) continue;
      const vals = new Int16Array((M + 1) * 4);
      for (let k = 0; k <= M; k++) {
        const q = qs[k];
        vals[k * 4] = Math.round(THREE.MathUtils.clamp(q.x, -1, 1) * 32767);
        vals[k * 4 + 1] = Math.round(THREE.MathUtils.clamp(q.y, -1, 1) * 32767);
        vals[k * 4 + 2] = Math.round(THREE.MathUtils.clamp(q.z, -1, 1) * 32767);
        vals[k * 4 + 3] = Math.round(THREE.MathUtils.clamp(q.w, -1, 1) * 32767);
      }
      const outAcc = pushAccessor(vals, 5122, 'VEC4', true);
      samplers.push({ input: timeAcc, output: outAcc, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: nodeIdx, path: 'rotation' } });
    }
    const animIdx = json.animations.findIndex((a) => a.name === clipName);
    json.animations[animIdx] = { name: clipName, channels, samplers };

    let maxUp = 0;
    for (let k = 0; k <= M; k++) {
      const prevK = (k - 1 + M) % M;
      boneNamesOrdered.forEach((bn, bi) => {
        if (/upperarm|lowerarm|hand|clavicle/.test(bn)) maxUp = Math.max(maxUp, THREE.MathUtils.radToDeg(qSeries[bi][prevK].angleTo(qSeries[bi][k])));
      });
    }
    const min = (a) => Math.min(...a.slice(0, M)), max = (a) => Math.max(...a.slice(0, M));
    summaries[clipName] = {
      durationSec: +dur.toFixed(4), bias: +bias.toFixed(4),
      kneeL: [+min(kLs).toFixed(1), +max(kLs).toFixed(1)], kneeR: [+min(kRs).toFixed(1), +max(kRs).toFixed(1)],
      ballYRangeL: [+min(ballLs).toFixed(3), +max(ballLs).toFixed(3)],
      pelYpp: +(max(pelYs) - min(pelYs)).toFixed(4), headYpp: +(max(headYs) - min(headYs)).toFixed(4),
      leanRange: [+min(leans).toFixed(3), +max(leans).toFixed(3)], maxUpperStepDeg: +maxUp.toFixed(1),
      nativeStride, channelsCount: channels.length,
    };
  }

  json.asset = json.asset || {};
  json.asset.copyright = 'Model, Idle_Loop & action clips: Quaternius (CC0 1.0). Walk_Loop: 100STYLE (Ian Mason, Sebastian Starke, Taku Komura; Daniel Holden BVH retarget, CC BY 4.0). Jog_Fwd_Loop & Sprint_Loop: CMU Graphics Lab Motion Capture Database (mocap.cs.cmu.edu, free for research and commercial use, NSF EIA-0196217), BVH conversion by Bruce Hahne. See LICENSE.txt.';

  json.__bin = Buffer.concat([bin, ...extraParts]);
  const finalBin = compactAllResources(json);
  const size = writeGlb(json, finalBin, targetPath);
  return { size, summaries };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const exIdx = process.argv.indexOf('--extract-from');
  if (exIdx >= 0) {
    extractCmuData(process.argv[exIdx + 1]);
    console.log('Extracted CMU source windows to', DATA_PATH);
  }
  const tIdx = process.argv.indexOf('--target');
  const targetPath = tIdx >= 0 ? process.argv[tIdx + 1] : path.join(ROOT, 'public', 'models', 'players', 'player-athlete.glb');
  const res = await bakeCmuRun(targetPath);
  console.log(JSON.stringify(res, null, 2));
}

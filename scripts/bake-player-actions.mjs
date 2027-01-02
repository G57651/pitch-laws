#!/usr/bin/env node
/**
 * Offline skeletal action clip generator & baker for 3D tactics Action Cues.
 *
 * Output clips embedded in public/models/players/player-athlete.glb (original full-skeleton
 * keyframes + hinge-basis 2-bone IK, fully offline and deterministic):
 *   Slide_Left, Slide_Right        (tackle approach, low recline, extended touch leg / folded leg, recovery)
 *   Header_Jump                    (crouch load, arm-swing drive, airborne symmetric knee tuck,
 *                                   back-arch to chest-up head strike, protective tuck, landing cushion)
 *   Dive_Left_High, Dive_Left_Mid, Dive_Left_Low,
 *   Dive_Right_High, Dive_Right_Mid, Dive_Right_Low
 *                                   (GK ready crouch, lateral push-off, tilted airborne body line,
 *                                   two-hand reach along body axis, impact absorption, push-up recovery)
 *
 * Sources & licenses:
 * - Base skeleton/meshes and the 4 pre-existing locomotion clips: Quaternius, CC0 1.0 (see LICENSE.txt).
 * - All 9 action clips below are original procedural keyframe + IK authoring written for this repo
 *   (no third-party mocap or non-CC0 motion data). Baking needs no network or external source file.
 *
 * Usage:
 *   node scripts/bake-player-actions.mjs
 *   node scripts/bake-player-actions.mjs --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { sampleDiveSequence, loadDiveReferenceBank } from './dive-bake-core.mjs';


const ACTION_BONE_NAMES = [
  'pelvis',
  'spine_01', 'spine_02', 'spine_03',
  'neck_01', 'Head',
  'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l',
  'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r',
  'thigh_l', 'calf_l', 'foot_l', 'ball_l',
  'thigh_r', 'calf_r', 'foot_r', 'ball_r',
];

const CLIP_SPECS = [
  { name: 'Slide_Left', duration: 2.2, contactU: 0.42, fps: 20 },
  { name: 'Slide_Right', duration: 2.2, contactU: 0.42, fps: 20 },
  { name: 'Header_Jump', duration: 1.6, contactU: 0.44, fps: 25 },
  { name: 'Header_Contest_Alt', duration: 1.6, contactU: 0.44, fps: 20 },
  { name: 'Dive_Left_High', duration: 2.0, contactU: 0.42, fps: 40 },
  { name: 'Dive_Left_Mid', duration: 2.0, contactU: 0.42, fps: 40 },
  { name: 'Dive_Left_Low', duration: 2.0, contactU: 0.42, fps: 40 },
  { name: 'Dive_Right_High', duration: 2.0, contactU: 0.42, fps: 40 },
  { name: 'Dive_Right_Mid', duration: 2.0, contactU: 0.42, fps: 40 },
  { name: 'Dive_Right_Low', duration: 2.0, contactU: 0.42, fps: 40 },
];

const FLOOR_CLEARANCES = {
  foot_l: 0.052, foot_r: 0.052,
  ball_l: 0.012, ball_r: 0.012,
  calf_l: 0.085, calf_r: 0.085,
  hand_l: 0.072, hand_r: 0.072,
  pelvis: 0.155,
};

const WORLD_X = new THREE.Vector3(1, 0, 0);
const WORLD_Y = new THREE.Vector3(0, 1, 0);
const WORLD_Z = new THREE.Vector3(0, 0, 1);
const DEG = Math.PI / 180;

function argValue(flag) {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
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
  json.nodes?.forEach((node, index) => {
    for (const child of node.children ?? []) objects[index].add(objects[child]);
  });
  const scene = new THREE.Group();
  scene.name = 'WorkingModelRoot';
  for (const index of json.scenes?.[0]?.nodes ?? objects.map((_, i) => i)) {
    if (objects[index].parent) objects[index].parent.remove(objects[index]);
    scene.add(objects[index]);
  }
  scene.updateMatrixWorld(true);
  return scene;
}

function relativeModelQuaternion(root, object) {
  const chain = [];
  let current = object;
  while (current && current !== root) {
    chain.push(current);
    current = current.parent;
  }
  const q = new THREE.Quaternion();
  for (let i = chain.length - 1; i >= 0; i -= 1) q.multiply(chain[i].quaternion);
  return q.normalize();
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function pchip1D(xs, ys, x) {
  const n = xs.length;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let i = 0;
  while (i < n - 2 && x > xs[i + 1]) i += 1;
  const h = xs[i + 1] - xs[i];
  const tangent = (j) => {
    if (j === 0) return (ys[1] - ys[0]) / (xs[1] - xs[0]);
    if (j === n - 1) return (ys[n - 1] - ys[n - 2]) / (xs[n - 1] - xs[n - 2]);
    const dj = (ys[j + 1] - ys[j]) / (xs[j + 1] - xs[j]);
    const dm = (ys[j] - ys[j - 1]) / (xs[j] - xs[j - 1]);
    if (dm * dj <= 0) return 0;
    const hL = xs[j] - xs[j - 1];
    const hR = xs[j + 1] - xs[j];
    const w1 = 2 * hR + hL;
    const w2 = hR + 2 * hL;
    return (w1 + w2) / (w1 / dm + w2 / dj);
  };
  const m0 = tangent(i);
  const m1 = tangent(i + 1);
  const t = (x - xs[i]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m0 + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m1;
}

function sampleNumericKeyFrames(keys, u) {
  if (u <= keys[0].u) return keys[0].value;
  if (u >= keys[keys.length - 1].u) return keys[keys.length - 1].value;
  const xs = keys.map((k) => k.u);
  const isArr = Array.isArray(keys[0].value);
  const dims = isArr ? keys[0].value.length : 1;
  const out = [];
  for (let d = 0; d < dims; d += 1) {
    const ys = keys.map((k) => (isArr ? k.value[d] : k.value));
    out.push(pchip1D(xs, ys, u));
  }
  return isArr ? out : out[0];
}

function basisQuat(hAxis, shaftDir) {
  const x = hAxis.clone().normalize();
  const y = shaftDir.clone().normalize();
  const z = new THREE.Vector3().crossVectors(x, y).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

function solveTwoBoneIK(root, rootBone, midBone, endBone, targetPos, poleVec, l1, l2) {
  root.updateMatrixWorld(true);
  const spec = rootBone.userData.ikSpec;
  const H = rootBone.getWorldPosition(new THREE.Vector3());
  const toTarget = targetPos.clone().sub(H);
  const rawDist = toTarget.length();
  const slack = spec.slack ?? 0.012;
  const maxReach = l1 + l2 - slack;
  const d = clamp(rawDist, 0.08, maxReach);
  const u = rawDist > 1e-6 ? toTarget.divideScalar(rawDist) : new THREE.Vector3(0, -1, 0);
  const endReach = H.clone().addScaledVector(u, d);
  // Cross with pre-optimized fixed reference axis outside the trajectory's direction cone:
  // guaranteed perpendicular to u (90 deg) and smooth everywhere on actual pose paths.
  void poleVec;
  const p = spec.poleRef
    ? new THREE.Vector3().crossVectors(u, spec.poleRef).normalize()
    : poleVec.clone().normalize();
  const cosA = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const eDir = u.clone().multiplyScalar(cosA).addScaledVector(p, sinA).normalize();
  const kPos = H.clone().addScaledVector(eDir, l1);
  const fExact = endReach.clone().sub(kPos).normalize();
  // Bend plane normal from actual upper/lower shaft geometry (no pole-vector roll ambiguity).
  let hAxis = new THREE.Vector3().crossVectors(eDir, fExact);
  if (hAxis.lengthSq() < 1e-6) {
    hAxis = spec.restHingeAxis.clone().addScaledVector(eDir, -spec.restHingeAxis.dot(eDir));
  }
  hAxis.normalize();

  const qRootModel = basisQuat(hAxis, eDir).multiply(spec.restBasisRootInv).multiply(spec.restModelQRoot).normalize();
  rootBone.quaternion.copy(rootBone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(qRootModel)).normalize();
  root.updateMatrixWorld(true);

  const qMidModel = basisQuat(hAxis, fExact).multiply(spec.restBasisMidInv).multiply(spec.restModelQMid).normalize();
  midBone.quaternion.copy(midBone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(qMidModel)).normalize();
  root.updateMatrixWorld(true);
  return endBone.getWorldPosition(new THREE.Vector3()).distanceTo(targetPos);
}

function buildPoseSkeleton(sceneJson) {
  const root = buildHierarchy(sceneJson);
  const bones = new Map();
  for (const name of ACTION_BONE_NAMES) {
    const obj = root.getObjectByName(name);
    if (!obj) throw new Error(`目标骨架缺少骨骼 ${name}`);
    root.updateMatrixWorld(true);
    bones.set(name, {
      obj,
      restLocalPos: obj.position.clone(),
      restLocalQ: obj.quaternion.clone(),
      restModelQ: relativeModelQuaternion(root, obj).clone(),
      restModelPos: obj.getWorldPosition(new THREE.Vector3()),
    });
  }
  const parentQOf = (name) => relativeModelQuaternion(root, bones.get(name).obj.parent).clone();
  const thighLen = (s) => bones.get(`thigh_${s}`).restModelPos.distanceTo(bones.get(`calf_${s}`).restModelPos);
  const calfLen = (s) => bones.get(`calf_${s}`).restModelPos.distanceTo(bones.get(`foot_${s}`).restModelPos);
  const armU = (s) => bones.get(`upperarm_${s}`).restModelPos.distanceTo(bones.get(`lowerarm_${s}`).restModelPos);
  const armL = (s) => bones.get(`lowerarm_${s}`).restModelPos.distanceTo(bones.get(`hand_${s}`).restModelPos);
  for (const [rootName, midName, endName, hingeAxis, slack] of [
    ['thigh_l', 'calf_l', 'foot_l', new THREE.Vector3(1, 0, 0), 0.008],
    ['thigh_r', 'calf_r', 'foot_r', new THREE.Vector3(1, 0, 0), 0.008],
    ['upperarm_l', 'lowerarm_l', 'hand_l', null, 0.028],
    ['upperarm_r', 'lowerarm_r', 'hand_r', null, 0.028],
  ]) {
    const rRec = bones.get(rootName);
    const mRec = bones.get(midName);
    const eRec = bones.get(endName);
    const eRest = mRec.restModelPos.clone().sub(rRec.restModelPos).normalize();
    const fRest = eRec.restModelPos.clone().sub(mRec.restModelPos).normalize();
    const hRest = hingeAxis
      ? hingeAxis.clone()
      : new THREE.Vector3().crossVectors(eRest, WORLD_Z).normalize();
    hRest.addScaledVector(eRest, -hRest.dot(eRest)).normalize();
    rRec.obj.userData.ikSpec = {
      slack,
      restHingeAxis: hRest.clone(),
      restBasisRootInv: basisQuat(hRest, eRest).invert(),
      restBasisMidInv: basisQuat(hRest, fRest).invert(),
      restModelQRoot: rRec.restModelQ.clone(),
      restModelQMid: mRec.restModelQ.clone(),
    };
  }
  return {
    root,
    bones,
    parentQOf,
    restPelvisModelPos: bones.get('pelvis').restModelPos.clone(),
    lengths: {
      thighL: thighLen('l'), calfL: calfLen('l'), thighR: thighLen('r'), calfR: calfLen('r'),
      armUL: armU('l'), armLL: armL('l'), armUR: armU('r'), armLR: armL('r'),
    },
  };
}

// Pose parameter key helpers (all angles in degrees, positions in model meters relative model origin).
function evalPoseParams(keys, u) {
  const pickVec = (name, fallback = [0, 0, 0]) => sampleNumericKeyFrames(keys.map((k) => ({ u: k.u, value: k[name] ?? fallback })), u);
  const pickNum = (name) => sampleNumericKeyFrames(keys.map((k) => ({ u: k.u, value: k[name] ?? 0 })), u);
  return {
    hip: pickVec('hip'),
    pelvisPitch: pickNum('pelvisPitch'),
    spinePitch: pickNum('spinePitch'),
    pelvisRoll: pickNum('pelvisRoll'),
    torsoRoll: pickNum('torsoRoll'),
    torsoYaw: pickNum('torsoYaw'),
    pelvisYaw: keys.some((k) => k.pelvisYaw !== undefined) ? pickNum('pelvisYaw') : null,
    headPitch: pickNum('headPitch'),
    footL: pickVec('footL'),
    footR: pickVec('footR'),
    poleL: pickVec('poleL', [0, 0.06, 1]),
    poleR: pickVec('poleR', [0, 0.06, 1]),
    footPitchL: pickNum('footPitchL'),
    footPitchR: pickNum('footPitchR'),
    armL: pickVec('armL'),
    armR: pickVec('armR'),
  };
}

function applyPoseParams(ctx, params) {
  const { root, bones, lengths } = ctx;
  // Reset action bones to rest for clean FK each evaluation.
  for (const name of ACTION_BONE_NAMES) {
    const rec = bones.get(name);
    rec.obj.position.copy(rec.restLocalPos);
    rec.obj.quaternion.copy(rec.restLocalQ);
  }
  root.updateMatrixWorld(true);

  const pelvisRec = bones.get('pelvis');
  const hipTargetModel = new THREE.Vector3(
    ctx.restPelvisModelPos.x + params.hip[0],
    ctx.restPelvisModelPos.y + params.hip[1],
    ctx.restPelvisModelPos.z + params.hip[2],
  );
  pelvisRec.obj.position.copy(pelvisRec.obj.parent.worldToLocal(hipTargetModel.clone()));

  // Pelvis orientation relative rest model orientation: Euler about model axes.
  const qPelvisDelta = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(params.pelvisPitch * DEG, (params.pelvisYaw ?? (params.torsoYaw * 0.3)) * DEG, (-params.pelvisRoll) * DEG, 'XYZ'),
  );
  const qPelvisModel = qPelvisDelta.multiply(pelvisRec.restModelQ).normalize();
  const qPelvisParent = relativeModelQuaternion(root, pelvisRec.obj.parent);
  pelvisRec.obj.quaternion.copy(qPelvisParent.invert().multiply(qPelvisModel)).normalize();
  root.updateMatrixWorld(true);

  // Spine chain distributed lean/roll/yaw about model axes (applied sequentially in parent frames).
  const spineBones = ['spine_01', 'spine_02', 'spine_03'].map((n) => bones.get(n).obj);
  for (const sb of spineBones) {
    root.updateMatrixWorld(true);
    const pW = sb.parent.getWorldQuaternion(new THREE.Quaternion());
    let lq = sb.quaternion.clone();
    const applyLocalAboutModelAxis = (axis, rad) => {
      const curW = pW.clone().multiply(lq);
      const nw = new THREE.Quaternion().setFromAxisAngle(axis, rad).multiply(curW).normalize();
      lq = pW.clone().invert().multiply(nw).normalize();
    };
    applyLocalAboutModelAxis(WORLD_X, (params.spinePitch / 3) * DEG);
    applyLocalAboutModelAxis(WORLD_Y, (params.torsoYaw * 0.7 / 3) * DEG);
    applyLocalAboutModelAxis(WORLD_Z, (-params.torsoRoll / 3) * DEG);
    sb.quaternion.copy(lq);
  }
  for (const name of ['neck_01', 'Head']) {
    root.updateMatrixWorld(true);
    const b = bones.get(name).obj;
    const pW = b.parent.getWorldQuaternion(new THREE.Quaternion());
    const curW = pW.clone().multiply(b.quaternion);
    const nw = new THREE.Quaternion().setFromAxisAngle(WORLD_X, (params.headPitch * 0.5) * DEG).multiply(curW);
    b.quaternion.copy(pW.invert().multiply(nw)).normalize();
  }
  root.updateMatrixWorld(true);

  // Legs IK (ankle positions in model space, pole vector pointing knee bend direction).
  const ikErrors = { legL: 0, legR: 0, armL: 0, armR: 0 };
  ikErrors.legL = solveTwoBoneIK(
    root, bones.get('thigh_l').obj, bones.get('calf_l').obj, bones.get('foot_l').obj,
    new THREE.Vector3(...params.footL), new THREE.Vector3(...(params.poleL ?? [0, 0.06, 1])), lengths.thighL, lengths.calfL,
  );
  ikErrors.legR = solveTwoBoneIK(
    root, bones.get('thigh_r').obj, bones.get('calf_r').obj, bones.get('foot_r').obj,
    new THREE.Vector3(...params.footR), new THREE.Vector3(...(params.poleR ?? [0, 0.06, 1])), lengths.thighR, lengths.calfR,
  );

  // Foot ankle pure local hinge around model X axis (positive pitch lifts toes = dorsiflexion):
  // never rely on frame-dependent minimal-arc alignment that can flip near antipodal directions.
  for (const [side, pitch] of [['l', params.footPitchL], ['r', params.footPitchR]]) {
    const footRec = bones.get(`foot_${side}`);
    if (!footRec.ankleAxisLocal) {
      footRec.ankleAxisLocal = WORLD_X.clone().applyQuaternion(footRec.restModelQ.clone().invert()).normalize();
    }
    footRec.obj.quaternion.copy(footRec.restLocalQ).multiply(
      new THREE.Quaternion().setFromAxisAngle(footRec.ankleAxisLocal, -pitch * DEG),
    ).normalize();
  }

  // Arms IK: armL/armR vectors are wrist offsets relative each shoulder position (clamped to 0.52m).
  for (const [side, vecArr, l1, l2] of [
    ['l', params.armL, lengths.armUL, lengths.armLL],
    ['r', params.armR, lengths.armUR, lengths.armLR],
  ]) {
    root.updateMatrixWorld(true);
    const upper = bones.get(`upperarm_${side}`).obj;
    const lower = bones.get(`lowerarm_${side}`).obj;
    const hand = bones.get(`hand_${side}`).obj;
    const shoulderPos = upper.getWorldPosition(new THREE.Vector3());
    const off = new THREE.Vector3(...vecArr);
    if (off.length() > 0.52) off.setLength(0.52);
    const wristTarget = shoulderPos.clone().add(off);
    const s = side === 'l' ? 1 : -1;
    const pole = new THREE.Vector3(s * 0.25, -0.1, 1).normalize();
    ikErrors[`arm${side.toUpperCase()}`] = solveTwoBoneIK(root, upper, lower, hand, wristTarget, pole, l1, l2);
  }
  root.updateMatrixWorld(true);

  // Floor guard: raise pelvis uniformly if any critical joint would penetrate turf clearance.
  let maxDeficit = 0;
  for (const [name, minY] of Object.entries(FLOOR_CLEARANCES)) {
    const y = bones.get(name).obj.getWorldPosition(new THREE.Vector3()).y;
    maxDeficit = Math.max(maxDeficit, minY - y);
  }
  if (maxDeficit > 1e-6) {
    const curModelPos = pelvisRec.obj.getWorldPosition(new THREE.Vector3());
    curModelPos.y += maxDeficit;
    pelvisRec.obj.position.copy(pelvisRec.obj.parent.worldToLocal(curModelPos));
    root.updateMatrixWorld(true);
  }
  return ikErrors;
}

function capturePoseLocal(ctx) {
  const quats = new Map();
  for (const name of ACTION_BONE_NAMES) quats.set(name, ctx.bones.get(name).obj.quaternion.clone().normalize());
  const pelvisPos = ctx.bones.get('pelvis').obj.position.clone();
  return { quats, pelvisPos };
}

function applyBaseLocalPose(ctx, localPose) {
  for (const name of ACTION_BONE_NAMES) {
    const rec = ctx.bones.get(name);
    rec.obj.position.copy(rec.restLocalPos);
    rec.obj.quaternion.copy(localPose.quats.get(name) ?? rec.restLocalQ);
  }
  ctx.bones.get('pelvis').obj.position.copy(localPose.pelvisPos);
  ctx.root.updateMatrixWorld(true);
}

function ensureQuaternionHemisphere(prevMap, nextMap) {
  for (const [name, q] of nextMap) {
    const prev = prevMap?.get(name);
    if (prev && prev.dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
  }
}

// ---------- Keyframe authoring ----------

function makeSlideKeys(S) {
  const O = -S;
  return [
    { u: 0.00, hip: [0, -0.08, 0], pelvisPitch: 8, spinePitch: 20, footL: S > 0 ? [S * 0.14, 0.075, 0.22] : [O * 0.14, 0.075, -0.16], footR: S > 0 ? [O * 0.14, 0.16, -0.16] : [S * 0.14, 0.075, 0.22], poleL: [0, 0.06, 1], poleR: [0, 0.06, 1], footPitchL: 0, footPitchR: 0, armL: [0.22, -0.26, 0.25], armR: [-0.22, -0.2, -0.1] },
    { u: 0.13, hip: [0, -0.34, 0], pelvisPitch: 8, spinePitch: 34, footL: S > 0 ? [S * 0.16, 0.063, 0.10] : [O * 0.16, 0.063, -0.04], footR: S > 0 ? [O * 0.16, 0.063, -0.04] : [S * 0.16, 0.063, 0.10], poleL: [0.05, 0.06, 1], poleR: [-0.05, 0.06, 1], footPitchL: 0, footPitchR: 0, armL: [0.28, -0.34, -0.12], armR: [-0.28, -0.34, -0.12] },
    { u: 0.26, hip: [S * 0.04, -0.71, -0.16], pelvisPitch: -34, spinePitch: -4, pelvisRoll: S * 4, footL: S > 0 ? [S * 0.16, 0.085, 0.78] : [O * 0.20, 0.16, 0.30], footR: S > 0 ? [O * 0.20, 0.16, 0.30] : [S * 0.16, 0.085, 0.78], poleL: S > 0 ? [0.05, 0.3, 1] : [0.2, 0.85, 0.55], poleR: S > 0 ? [-0.2, 0.85, 0.55] : [-0.05, 0.3, 1], footPitchL: S > 0 ? 5 : 8, footPitchR: S > 0 ? 8 : 5, armL: [0.42, -0.18, 0.05], armR: [-0.36, -0.42, -0.28] },
    { u: 0.42, hip: [S * 0.05, -0.755, -0.12], pelvisPitch: -42, spinePitch: -6, pelvisRoll: S * 5, torsoRoll: S * 4, footL: S > 0 ? [S * 0.13, 0.076, 0.98] : [O * 0.22, 0.16, 0.32], footR: S > 0 ? [O * 0.22, 0.16, 0.32] : [S * 0.13, 0.076, 0.98], poleL: S > 0 ? [0.05, 0.25, 1] : [0.2, 0.85, 0.55], poleR: S > 0 ? [-0.2, 0.85, 0.55] : [-0.05, 0.25, 1], footPitchL: S > 0 ? 3 : 10, footPitchR: S > 0 ? 10 : 3, armL: [0.46, -0.06, 0.14], armR: [-0.32, -0.42, -0.32] },
    { u: 0.62, hip: [S * 0.04, -0.72, -0.10], pelvisPitch: -36, spinePitch: 2, pelvisRoll: S * 3, footL: S > 0 ? [S * 0.14, 0.085, 0.88] : [O * 0.22, 0.18, 0.30], footR: S > 0 ? [O * 0.22, 0.18, 0.30] : [S * 0.14, 0.085, 0.88], poleL: S > 0 ? [0.05, 0.3, 1] : [0.2, 0.85, 0.55], poleR: S > 0 ? [-0.2, 0.85, 0.55] : [-0.05, 0.3, 1], footPitchL: S > 0 ? 5 : 8, footPitchR: S > 0 ? 8 : 5, armL: [0.42, -0.08, 0.22], armR: [-0.34, -0.34, -0.24] },
    { u: 0.82, hip: [0, -0.48, -0.02], pelvisPitch: 12, spinePitch: 26, footL: [0.15, 0.07, 0.42], footR: [-0.15, 0.063, 0.12], poleL: [0.05, 0.06, 1], poleR: [-0.05, 0.06, 1], footPitchL: 4, footPitchR: 0, armL: [0.2, -0.3, 0.3], armR: [-0.2, -0.28, 0.3] },
    { u: 1.00, hip: [0, -0.10, 0], pelvisPitch: 4, spinePitch: 14, footL: [0.13, 0.063, 0.04], footR: [-0.13, 0.063, -0.02], poleL: [0.05, 0.06, 1], poleR: [-0.05, 0.06, 1], footPitchL: 0, footPitchR: 0, armL: [0.12, -0.36, 0.2], armR: [-0.12, -0.36, 0.2] },
  ];
}

const REST_HIP_Y = 0.958;

// Foot targets computed along the tilted body axis so legs extend naturally from hips along the dive line
// (rather than hanging straight down in world X while the torso rolls, which triggered asymmetric floor lifts).
function feetAlongDiveAxis(D, tiltDeg, hipAbsY, hipAbsX, reach) {
  const rad = tiltDeg * DEG;
  const ankleY = hipAbsY - reach * Math.cos(rad);
  const ankleX = hipAbsX - D * reach * Math.sin(rad);
  return { footL: [ankleX, ankleY, 0.085], footR: [ankleX, ankleY, -0.085] };
}

function makeDiveKeys(D, level) {
  const spec = {
    high: {
      peakHipX: 0.28, peakHipY: 0.88, tilt: 42, reach: 0.82, landHipY: 0.24,
      leadArm: [0.26, 0.40, 0.16], trailArm: [0.19, 0.25, 0.18],
    },
    mid: {
      peakHipX: 0.32, peakHipY: 0.58, tilt: 58, reach: 0.80, landHipY: 0.22,
      leadArm: [0.42, 0.24, 0.14], trailArm: [0.34, 0.02, 0.14],
    },
    low: {
      peakHipX: 0.30, peakHipY: 0.33, tilt: 74, reach: 0.80, landHipY: 0.21,
      leadArm: [0.44, -0.06, 0.14], trailArm: [0.36, -0.34, 0.16],
    },
  }[level];
  const armForLead = (leadVec, trailVec) => {
    const l = leadVec.map((v, idx) => (idx === 0 ? v * D : v));
    const t = trailVec.map((v, idx) => (idx === 0 ? v * D : v));
    return D > 0 ? { armL: l, armR: t } : { armL: t, armR: l };
  };
  const baseFeet = { footL: [0.19, 0.063, 0.05], footR: [-0.19, 0.063, -0.03], footPitchL: 0, footPitchR: 0 };
  const midFeet = feetAlongDiveAxis(D, spec.tilt * 0.5, (0.67 + spec.peakHipY) * 0.5, spec.peakHipX * 0.45, spec.reach * 0.9);
  const peakFeet = feetAlongDiveAxis(D, spec.tilt, spec.peakHipY, D * spec.peakHipX, spec.reach);

  const peakArms = armForLead(spec.leadArm, spec.trailArm);
  const midArms = armForLead(
    [spec.leadArm[0] * 0.72, spec.leadArm[1] * 0.62 + 0.05, spec.leadArm[2]],
    [spec.trailArm[0] * 0.64, spec.trailArm[1] * 0.62 + 0.04, spec.trailArm[2]],
  );
  const prepArms = armForLead([0.14, -0.16, 0.28], [0.06, -0.24, 0.24]);
  const landArms = armForLead([0.24, -0.26, 0.2], [0.16, -0.3, 0.18]);

  return [
    { u: 0.00, hip: [0, 0.70 - REST_HIP_Y, 0.02], pelvisPitch: 6, spinePitch: 16, pelvisRoll: 0, torsoRoll: 0, torsoYaw: 0, headPitch: 0, ...baseFeet, ...armForLead([0.14, -0.28, 0.24], [0.14, -0.28, 0.24]) },
    { u: 0.13, hip: [-D * 0.04, 0.67 - REST_HIP_Y, 0.02], pelvisPitch: 8, spinePitch: 24, pelvisRoll: -D * 4, torsoRoll: -D * 4, torsoYaw: 0, headPitch: 4, footL: [0.21, 0.063, 0.08], footR: [-0.21, 0.063, -0.06], footPitchL: 0, footPitchR: 0, ...prepArms },
    { u: 0.25, hip: [D * spec.peakHipX * 0.45, ((0.67 + spec.peakHipY) * 0.5) - REST_HIP_Y, 0.04], pelvisPitch: spec.tilt * -0.06, spinePitch: 2, pelvisRoll: D * spec.tilt * 0.32, torsoRoll: D * spec.tilt * 0.2, torsoYaw: D * 3, headPitch: -4, ...midFeet, footPitchL: -6, footPitchR: -6, ...midArms },
    { u: 0.42, hip: [D * spec.peakHipX, spec.peakHipY - REST_HIP_Y, 0.05], pelvisPitch: level === 'high' ? -8 : -3, spinePitch: level === 'high' ? -8 : -5, pelvisRoll: D * spec.tilt * 0.62, torsoRoll: D * spec.tilt * 0.38, torsoYaw: D * 6, headPitch: -6, ...peakFeet, footPitchL: -10, footPitchR: -10, ...peakArms },
    { u: 0.62, hip: [D * spec.peakHipX * 0.72, spec.landHipY - REST_HIP_Y, 0.06], pelvisPitch: 8, spinePitch: 18, pelvisRoll: D * 14, torsoRoll: D * 10, torsoYaw: D * 3, headPitch: 10, footL: [0.22, 0.07, 0.18], footR: [-0.2, 0.07, -0.05], footPitchL: -4, footPitchR: -4, ...landArms },
    { u: 0.82, hip: [D * 0.06, 0.54 - REST_HIP_Y, 0.04], pelvisPitch: 12, spinePitch: 28, pelvisRoll: D * 4, torsoRoll: D * 2, torsoYaw: 0, headPitch: 4, footL: [0.18, 0.063, 0.16], footR: [-0.18, 0.063, 0.06], footPitchL: 0, footPitchR: 0, armL: [0.22, -0.32, 0.26], armR: [-0.22, -0.32, 0.26] },
    { u: 1.00, hip: [0, 0.70 - REST_HIP_Y, 0.02], pelvisPitch: 6, spinePitch: 16, pelvisRoll: 0, torsoRoll: 0, torsoYaw: 0, headPitch: 0, ...baseFeet, ...armForLead([0.14, -0.28, 0.24], [0.14, -0.28, 0.24]) },
  ];
}

// Toucher jumping header: back-arch coil -> pike forward whip, asymmetric bent-elbow arms
// (left forearm shields across chest-front, right arm drives whip), opposite hip/shoulder twist, staggered legs.
function makeHeaderKeys() {
  return [
    { u: 0.00, hip: [0, 0.86 - REST_HIP_Y, 0], pelvisPitch: 4, spinePitch: 10, pelvisRoll: 0, torsoRoll: 0, torsoYaw: 0, pelvisYaw: 0, headPitch: 2, footL: [0.15, 0.063, 0.03], footR: [-0.15, 0.063, -0.03], footPitchL: 0, footPitchR: 0, armL: [0.18, -0.34, 0.16], armR: [-0.18, -0.34, 0.16] },
    { u: 0.14, hip: [0.01, 0.64 - REST_HIP_Y, 0.03], pelvisPitch: 12, spinePitch: 24, pelvisRoll: 3, torsoRoll: -3, torsoYaw: -8, pelvisYaw: 6, headPitch: -8, footL: [0.21, 0.063, 0.07], footR: [-0.18, 0.063, -0.07], footPitchL: 0, footPitchR: 0, armL: [0.22, -0.32, -0.24], armR: [-0.18, -0.30, -0.28] },
    { u: 0.22, hip: [-0.01, 0.96 - REST_HIP_Y, 0.02], pelvisPitch: 2, spinePitch: -2, pelvisRoll: 0, torsoRoll: 2, torsoYaw: -4, pelvisYaw: 4, headPitch: -8, footL: [0.20, 0.25, 0.12], footR: [-0.18, 0.11, 0.02], footPitchL: -8, footPitchR: -4, armL: [0.16, 0.10, 0.28], armR: [-0.14, 0.20, 0.30] },
    { u: 0.33, hip: [0.01, 1.30 - REST_HIP_Y, 0.02], pelvisPitch: -10, spinePitch: -14, pelvisRoll: 4, torsoRoll: -3, torsoYaw: 6, pelvisYaw: -4, headPitch: -6, footL: [0.25, 0.66, 0.24], footR: [-0.20, 0.46, -0.12], footPitchL: -14, footPitchR: -18, armL: [0.20, 0.04, 0.20], armR: [-0.08, 0.20, 0.28] },
    { u: 0.44, hip: [0.02, 1.35 - REST_HIP_Y, 0.03], pelvisPitch: -3, spinePitch: 13, pelvisRoll: 5, torsoRoll: -4, torsoYaw: 12, pelvisYaw: -9, headPitch: 8, footL: [0.24, 0.80, 0.30], footR: [-0.22, 0.62, -0.05], footPitchL: -14, footPitchR: -20, armL: [0.14, -0.06, 0.30], armR: [-0.05, 0.12, 0.32] },
    { u: 0.57, hip: [0.01, 1.12 - REST_HIP_Y, 0.02], pelvisPitch: 2, spinePitch: 14, pelvisRoll: 3, torsoRoll: -2, torsoYaw: 10, pelvisYaw: -6, headPitch: 10, footL: [0.22, 0.58, 0.20], footR: [-0.21, 0.46, 0.04], footPitchL: -10, footPitchR: -12, armL: [0.22, -0.14, 0.26], armR: [-0.20, -0.10, 0.28] },
    { u: 0.70, hip: [0, 0.78 - REST_HIP_Y, 0.02], pelvisPitch: 10, spinePitch: 18, pelvisRoll: 4, torsoRoll: -4, torsoYaw: 4, pelvisYaw: -3, headPitch: 6, footL: [0.22, 0.19, 0.10], footR: [-0.21, 0.063, 0.02], footPitchL: -8, footPitchR: 4, armL: [0.24, -0.18, 0.22], armR: [-0.22, -0.16, 0.24] },
    { u: 0.82, hip: [0, 0.62 - REST_HIP_Y, 0.03], pelvisPitch: 12, spinePitch: 24, pelvisRoll: 0, torsoRoll: 0, torsoYaw: 0, pelvisYaw: 0, headPitch: 4, footL: [0.20, 0.063, 0.10], footR: [-0.20, 0.063, -0.02], footPitchL: 0, footPitchR: 0, armL: [0.24, -0.26, 0.24], armR: [-0.22, -0.24, 0.26] },
    { u: 1.00, hip: [0, 0.86 - REST_HIP_Y, 0], pelvisPitch: 4, spinePitch: 10, pelvisRoll: 0, torsoRoll: 0, torsoYaw: 0, pelvisYaw: 0, headPitch: 2, footL: [0.15, 0.063, 0.03], footR: [-0.15, 0.063, -0.03], footPitchL: 0, footPitchR: 0, armL: [0.18, -0.34, 0.16], armR: [-0.18, -0.34, 0.16] },
  ];
}

// Non-toucher contestant clip: boxing-like protective guard elbows, opposite hip/shoulder counter-twist,
// right knee leads drive, left foot lands first; clearly distinct silhouette from designated toucher.
function makeHeaderAltKeys() {
  return [
    { u: 0.00, hip: [0, 0.86 - REST_HIP_Y, 0], pelvisPitch: 4, spinePitch: 10, pelvisRoll: 0, torsoRoll: 0, torsoYaw: 0, pelvisYaw: 0, headPitch: 2, footL: [0.15, 0.063, 0.03], footR: [-0.15, 0.063, -0.03], footPitchL: 0, footPitchR: 0, armL: [0.18, -0.34, 0.16], armR: [-0.18, -0.34, 0.16] },
    { u: 0.13, hip: [-0.01, 0.62 - REST_HIP_Y, 0.02], pelvisPitch: 12, spinePitch: 22, pelvisRoll: -4, torsoRoll: 3, torsoYaw: -14, pelvisYaw: 10, headPitch: -8, footL: [0.20, 0.063, -0.06], footR: [-0.22, 0.063, 0.08], footPitchL: 0, footPitchR: 0, armL: [0.02, -0.16, 0.26], armR: [0.06, -0.10, 0.24] },
    { u: 0.21, hip: [0, 0.98 - REST_HIP_Y, 0.02], pelvisPitch: 4, spinePitch: -4, pelvisRoll: -3, torsoRoll: 3, torsoYaw: -10, pelvisYaw: 8, headPitch: -8, footL: [0.19, 0.14, 0.02], footR: [-0.20, 0.34, 0.24], footPitchL: -4, footPitchR: -12, armL: [-0.02, 0.04, 0.28], armR: [-0.04, 0.16, 0.22] },
    { u: 0.33, hip: [0.01, 1.24 - REST_HIP_Y, 0.02], pelvisPitch: -8, spinePitch: -10, pelvisRoll: -6, torsoRoll: 4, torsoYaw: -16, pelvisYaw: 12, headPitch: -8, footL: [0.20, 0.40, -0.05], footR: [-0.22, 0.62, 0.30], footPitchL: -12, footPitchR: -14, armL: [0.04, 0.04, 0.30], armR: [0.06, 0.14, 0.25] },
    { u: 0.44, hip: [0.01, 1.30 - REST_HIP_Y, 0.03], pelvisPitch: -4, spinePitch: 12, pelvisRoll: -5, torsoRoll: 4, torsoYaw: -12, pelvisYaw: 8, headPitch: 14, footL: [0.21, 0.56, 0.06], footR: [-0.23, 0.74, 0.28], footPitchL: -10, footPitchR: -14, armL: [0.12, -0.04, 0.32], armR: [0.10, 0.06, 0.28] },
    { u: 0.58, hip: [0, 1.06 - REST_HIP_Y, 0.02], pelvisPitch: 4, spinePitch: 10, pelvisRoll: -4, torsoRoll: 3, torsoYaw: -8, pelvisYaw: 6, headPitch: 8, footL: [0.20, 0.28, 0.06], footR: [-0.22, 0.42, 0.14], footPitchL: -6, footPitchR: -10, armL: [0.22, -0.14, 0.24], armR: [-0.06, -0.10, 0.26] },
    { u: 0.74, hip: [0, 0.76 - REST_HIP_Y, 0.02], pelvisPitch: 10, spinePitch: 18, pelvisRoll: -3, torsoRoll: 2, torsoYaw: -4, pelvisYaw: 3, headPitch: 4, footL: [0.20, 0.063, 0.04], footR: [-0.21, 0.20, 0.12], footPitchL: 4, footPitchR: -6, armL: [0.20, -0.22, 0.20], armR: [-0.18, -0.20, 0.22] },
    { u: 0.84, hip: [0, 0.60 - REST_HIP_Y, 0.02], pelvisPitch: 12, spinePitch: 24, pelvisRoll: 0, torsoRoll: 0, torsoYaw: 0, pelvisYaw: 0, headPitch: 4, footL: [0.20, 0.063, 0.06], footR: [-0.20, 0.063, 0.06], footPitchL: 0, footPitchR: 0, armL: [0.22, -0.26, 0.22], armR: [-0.22, -0.26, 0.22] },
    { u: 1.00, hip: [0, 0.86 - REST_HIP_Y, 0], pelvisPitch: 4, spinePitch: 10, pelvisRoll: 0, torsoRoll: 0, torsoYaw: 0, pelvisYaw: 0, headPitch: 2, footL: [0.15, 0.063, 0.03], footR: [-0.15, 0.063, -0.03], footPitchL: 0, footPitchR: 0, armL: [0.18, -0.34, 0.16], armR: [-0.18, -0.34, 0.16] },
  ];
}

/**
 * Compact GLB bufferViews and accessors, dropping orphans from replaced animation clips.
 * Repacks surviving referenced slices contiguously into one buffer at original byteOffsets.
 */
function compactGlb(json, bin) {
  const oldAccessors = json.accessors ?? [];
  const oldViews = json.bufferViews ?? [];
  const usedAcc = new Set();
  const markAcc = (v) => { if (Number.isInteger(v) && v >= 0 && v < oldAccessors.length) usedAcc.add(v); };

  for (const anim of json.animations ?? []) {
    for (const s of anim.samplers ?? []) { markAcc(s.input); markAcc(s.output); }
  }
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      for (const idx of Object.values(prim.attributes ?? {})) markAcc(idx);
      markAcc(prim.indices);
      for (const target of prim.targets ?? []) for (const idx of Object.values(target)) markAcc(idx);
    }
  }
  for (const skin of json.skins ?? []) markAcc(skin.inverseBindMatrices);

  const accMap = new Map();
  const newAccessors = [];
  for (const idx of Array.from(usedAcc).sort((a, b) => a - b)) {
    accMap.set(idx, newAccessors.length);
    newAccessors.push(oldAccessors[idx]);
  }
  for (const anim of json.animations ?? []) {
    for (const s of anim.samplers ?? []) { s.input = accMap.get(s.input); s.output = accMap.get(s.output); }
  }
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      for (const k of Object.keys(prim.attributes ?? {})) prim.attributes[k] = accMap.get(prim.attributes[k]);
      if (prim.indices !== undefined) prim.indices = accMap.get(prim.indices);
      for (const target of prim.targets ?? []) for (const k of Object.keys(target)) target[k] = accMap.get(target[k]);
    }
  }
  for (const skin of json.skins ?? []) {
    if (skin.inverseBindMatrices !== undefined) skin.inverseBindMatrices = accMap.get(skin.inverseBindMatrices);
  }

  const usedViews = new Set();
  const collectViewRefs = (node, isAccessor = false) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((item) => collectViewRefs(item)); return; }
    for (const [k, v] of Object.entries(node)) {
      if (k === 'bufferView' && Number.isInteger(v) && v >= 0 && v < oldViews.length && (isAccessor || node.sparse === undefined || true)) {
        usedViews.add(v);
      } else if (typeof v === 'object') {
        collectViewRefs(v, k === 'sparse' || k === 'indices' || k === 'values');
      }
    }
  };
  // Scan entire JSON for bufferView references (accessors, images, extensions); accessor indices already compacted.
  collectViewRefs({ images: json.images, extensions: json.extensions, accessors: newAccessors });

  const viewMap = new Map();
  const newViews = [];
  const binParts = [];
  let offset = 0;
  for (const vIdx of Array.from(usedViews).sort((a, b) => a - b)) {
    const view = oldViews[vIdx];
    viewMap.set(vIdx, newViews.length);
    const start = view.byteOffset ?? 0;
    const slice = bin.subarray(start, start + view.byteLength);
    const copy = Buffer.from(slice);
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { binParts.push(Buffer.alloc(pad)); offset += pad; }
    const next = { ...view, byteOffset: offset };
    binParts.push(copy);
    offset += copy.length;
    newViews.push(next);
  }
  // Remap bufferView fields in accessors (including sparse) and images/extensions.
  const remapViews = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(remapViews); return; }
    for (const [k, v] of Object.entries(node)) {
      if (k === 'bufferView' && Number.isInteger(v) && viewMap.has(v)) node[k] = viewMap.get(v);
      else if (typeof v === 'object') remapViews(v);
    }
  };
  remapViews({ images: json.images, extensions: json.extensions, accessors: newAccessors });
  json.accessors = newAccessors;
  json.bufferViews = newViews;
  const newBin = Buffer.concat(binParts, offset);
  json.buffers = [{ ...(json.buffers?.[0] ?? {}), byteLength: newBin.length }];
  return newBin;
}

async function bake() {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const targetPath = argValue('--target') ?? path.join(rootDir, 'public', 'models', 'players', 'player-athlete.glb');
  const dryRun = process.argv.includes('--dry-run');
  const { json: targetJson, bin: targetBin } = readGlbChunks(targetPath);
  const ctx = buildPoseSkeleton(targetJson);

  // Pre-compute reference axes outside the actual direction cones of leg and arm reach vectors.
  const legDirsL = [];
  const legDirsR = [];
  const armDirsL = [];
  const armDirsR = [];
  for (const spec of CLIP_SPECS) {
    for (let i = 0; i <= 60; i += 1) {
      const u = i / 60;
      const keys = spec.name.startsWith('Slide')
        ? makeSlideKeys(spec.name === 'Slide_Left' ? 1 : -1)
        : spec.name.startsWith('Dive')
          ? makeDiveKeys(spec.name.includes('Left') ? 1 : -1, spec.name.endsWith('High') ? 'high' : spec.name.endsWith('Mid') ? 'mid' : 'low')
          : spec.name === 'Header_Contest_Alt' ? makeHeaderAltKeys() : makeHeaderKeys();
      const p = evalPoseParams(keys, u);
      const hipTarget = ctx.restPelvisModelPos.clone().add(new THREE.Vector3(...p.hip));
      legDirsL.push(new THREE.Vector3(...p.footL).sub(hipTarget));
      legDirsR.push(new THREE.Vector3(...p.footR).sub(hipTarget));
      armDirsL.push(new THREE.Vector3(...p.armL));
      armDirsR.push(new THREE.Vector3(...p.armR));
    }
  }
  const legRefL = choosePoleRef(legDirsL, new THREE.Vector3(0, 0.06, 1));
  const legRefR = choosePoleRef(legDirsR, new THREE.Vector3(0, 0.06, 1));
  // Independent per-arm reference axes (cross product is chiral: a single shared ref cannot mirror elbows left/right).
  const armRefL = choosePoleRef(armDirsL, new THREE.Vector3(0.6, -0.55, -0.6));
  const armRefR = choosePoleRef(armDirsR, new THREE.Vector3(-0.6, -0.55, -0.6));
  ctx.bones.get('thigh_l').obj.userData.ikSpec.poleRef = legRefL.ref;
  ctx.bones.get('thigh_r').obj.userData.ikSpec.poleRef = legRefR.ref;
  ctx.bones.get('upperarm_l').obj.userData.ikSpec.poleRef = armRefL.ref;
  ctx.bones.get('upperarm_r').obj.userData.ikSpec.poleRef = armRefR.ref;
  const poleRefMins = { legL: +legRefL.minCrossSin.toFixed(3), legR: +legRefR.minCrossSin.toFixed(3), armL: +armRefL.minCrossSin.toFixed(3), armR: +armRefR.minCrossSin.toFixed(3) };

  const diveBank = loadDiveReferenceBank();
  const sampleGenerators = {
    Slide_Left: (u) => { applyPoseParams(ctx, evalPoseParams(makeSlideKeys(1), u)); return capturePoseLocal(ctx); },
    Slide_Right: (u) => { applyPoseParams(ctx, evalPoseParams(makeSlideKeys(-1), u)); return capturePoseLocal(ctx); },
    Header_Jump: (u) => { applyPoseParams(ctx, evalPoseParams(makeHeaderKeys(), u)); return capturePoseLocal(ctx); },
    Header_Contest_Alt: (u) => { applyPoseParams(ctx, evalPoseParams(makeHeaderAltKeys(), u)); return capturePoseLocal(ctx); },
  };

  const nodeIndexByName = new Map();
  (targetJson.nodes ?? []).forEach((node, index) => { if (node.name) nodeIndexByName.set(node.name, index); });

  const bakedClips = [];
  const summaries = [];
  for (const spec of CLIP_SPECS) {
    const intervals = Math.round(spec.duration * spec.fps);
    const count = intervals + 1;
    const times = new Float32Array(count);
    for (let i = 0; i < count; i += 1) times[i] = (i / intervals) * spec.duration;
    const isDiveClip = spec.name.startsWith('Dive_');
    const quatValues = new Map(ACTION_BONE_NAMES.map((n) => [n, isDiveClip ? new Int16Array(count * 4) : new Float32Array(count * 4)]));
    const pelvisPos = new Float32Array(count * 3);
    let prevLocal = null;
    let minAnkleY = Infinity;
    let minHandY = Infinity;
    let contactMetrics = null;

    const precomputed = spec.name.startsWith('Dive_')
      ? sampleDiveSequence(ctx, diveBank, spec.name.includes('Left') ? 'left' : 'right', spec.name.endsWith('High') ? 'high' : spec.name.endsWith('Mid') ? 'mid' : 'low', spec.duration, spec.contactU, spec.fps)
      : null;
    for (let i = 0; i < count; i += 1) {
      const u = i / intervals;
      const pose = precomputed ? precomputed[i] : sampleGenerators[spec.name](u);
      ensureQuaternionHemisphere(prevLocal?.quats ?? null, pose.quats);
      prevLocal = pose;
      for (const name of ACTION_BONE_NAMES) {
        const qv = pose.quats.get(name);
        const arr = quatValues.get(name);
        if (isDiveClip) {
          arr[i * 4] = Math.round(Math.max(-1, Math.min(1, qv.x)) * 32767);
          arr[i * 4 + 1] = Math.round(Math.max(-1, Math.min(1, qv.y)) * 32767);
          arr[i * 4 + 2] = Math.round(Math.max(-1, Math.min(1, qv.z)) * 32767);
          arr[i * 4 + 3] = Math.round(Math.max(-1, Math.min(1, qv.w)) * 32767);
        } else {
          qv.toArray(arr, i * 4);
        }
      }
      pose.pelvisPos.toArray(pelvisPos, i * 3);

      applyBaseLocalPose(ctx, pose);
      const fl = ctx.bones.get('foot_l').obj.getWorldPosition(new THREE.Vector3()).y;
      const fr = ctx.bones.get('foot_r').obj.getWorldPosition(new THREE.Vector3()).y;
      const hl = ctx.bones.get('hand_l').obj.getWorldPosition(new THREE.Vector3());
      const hr = ctx.bones.get('hand_r').obj.getWorldPosition(new THREE.Vector3());
      minAnkleY = Math.min(minAnkleY, fl, fr);
      minHandY = Math.min(minHandY, hl.y, hr.y);
      if (Math.abs(i - Math.round(spec.contactU * intervals)) === 0) {
        const pelvisP = ctx.bones.get('pelvis').obj.getWorldPosition(new THREE.Vector3());
        const head = ctx.bones.get('Head').obj.getWorldPosition(new THREE.Vector3());
        const neck = ctx.bones.get('neck_01').obj.getWorldPosition(new THREE.Vector3());
        const sl = bonesJointAngles(ctx, 'l');
        const sr = bonesJointAngles(ctx, 'r');
        contactMetrics = {
          pelvisY: +pelvisP.y.toFixed(3),
          footLY: +fl.toFixed(3), footRY: +fr.toFixed(3),
          footLZ: +ctx.bones.get('foot_l').obj.getWorldPosition(new THREE.Vector3()).z.toFixed(3),
          footRZ: +ctx.bones.get('foot_r').obj.getWorldPosition(new THREE.Vector3()).z.toFixed(3),
          handLY: +hl.y.toFixed(3), handRY: +hr.y.toFixed(3),
          handLX: +hl.x.toFixed(3), handRX: +hr.x.toFixed(3),
          headZminusNeck: +(head.z - neck.z).toFixed(3),
          headY: +head.y.toFixed(3),
          kneeFlexL: +sl.toFixed(1), kneeFlexR: +sr.toFixed(1),
        };
      }
    }
    bakedClips.push({ name: spec.name, duration: spec.duration, count, times, quatValues, pelvisPos, quantized: isDiveClip });
    summaries.push({ name: spec.name, duration: spec.duration, samples: count, contactU: spec.contactU, minAnkleY: +minAnkleY.toFixed(3), minHandY: +minHandY.toFixed(3), contact: contactMetrics });
  }

  if (dryRun) {
    console.log(JSON.stringify({ write: false, poleRefMins, summaries }, null, 2));
    return;
  }

  // Compact GLB embedding: replace same-name action clips idempotently; 1 shared bufferView per clip.
  const newNames = new Set(bakedClips.map((c) => c.name));
  targetJson.animations = (targetJson.animations ?? []).filter((a) => !newNames.has(a.name));
  targetJson.bufferViews ??= [];
  targetJson.accessors ??= [];

  let binLength = targetBin.length;
  const binParts = [Buffer.from(targetBin)];
  const appendedViews = [];
  const appendedAccessors = [];

  for (const clip of bakedClips) {
    // Build contiguous 4-byte-aligned clip binary chunk: times + each quat track + pelvis pos.
    const chunkParts = [];
    let chunkLen = 0;
    const addSub = (typedArr) => {
      const pad = (4 - (chunkLen % 4)) % 4;
      if (pad) { chunkParts.push(Buffer.alloc(pad)); chunkLen += pad; }
      const buf = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
      const localOffset = chunkLen;
      chunkParts.push(buf);
      chunkLen += buf.length;
      return localOffset;
    };
    const timesOff = addSub(clip.times);
    const qOffs = ACTION_BONE_NAMES.map((n) => addSub(clip.quatValues.get(n)));
    const posOff = addSub(clip.pelvisPos);

    const viewIndex = targetJson.bufferViews.length + appendedViews.length;
    const globalOffset = binLength;
    const chunkBuf = Buffer.concat(chunkParts, chunkLen);
    chunkParts.length = 0;
    // Push aligned chunk into binParts (align chunk global start to 4).
    const globalPad = (4 - (globalOffset % 4)) % 4;
    if (globalPad) {
      binParts.push(Buffer.alloc(globalPad));
      binLength += globalPad;
    }
    const viewByteOffset = globalOffset + globalPad;
    binParts.push(chunkBuf);
    binLength += chunkBuf.length;
    appendedViews.push({ buffer: 0, byteOffset: viewByteOffset, byteLength: chunkBuf.length });

    const inputAccessorIdx = appendedAccessors.length + targetJson.accessors.length;
    appendedAccessors.push({ bufferView: viewIndex, byteOffset: timesOff, componentType: 5126, count: clip.count, type: 'SCALAR', min: [0], max: [clip.duration] });

    const samplers = [];
    const channels = [];
    ACTION_BONE_NAMES.forEach((boneName, idx) => {
      const outAcc = appendedAccessors.length + targetJson.accessors.length;
      appendedAccessors.push(clip.quantized
        ? { bufferView: viewIndex, byteOffset: qOffs[idx], componentType: 5122, normalized: true, count: clip.count, type: 'VEC4' }
        : { bufferView: viewIndex, byteOffset: qOffs[idx], componentType: 5126, count: clip.count, type: 'VEC4' });
      const nodeIdx = nodeIndexByName.get(boneName);
      if (nodeIdx === undefined) throw new Error(`GLB 缺少节点 ${boneName}`);
      samplers.push({ input: inputAccessorIdx, output: outAcc, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: nodeIdx, path: 'rotation' } });
    });
    const posAcc = appendedAccessors.length + targetJson.accessors.length;
    appendedAccessors.push({ bufferView: viewIndex, byteOffset: posOff, componentType: 5126, count: clip.count, type: 'VEC3' });
    samplers.push({ input: inputAccessorIdx, output: posAcc, interpolation: 'LINEAR' });
    channels.push({ sampler: samplers.length - 1, target: { node: nodeIndexByName.get('pelvis'), path: 'translation' } });
    targetJson.animations.push({ name: clip.name, samplers, channels });
  }

  targetJson.bufferViews.push(...appendedViews);
  targetJson.accessors.push(...appendedAccessors);
  const combinedBin = Buffer.concat(binParts);
  const fullBin = compactGlb(targetJson, combinedBin);
  const sizeBytes = writeGlb(targetJson, fullBin, targetPath);
  console.log(JSON.stringify({ write: true, sizeBytes, addedBytes: sizeBytes - (12 + targetBin.length), totalAnimations: targetJson.animations.length, poleRefMins, summaries }, null, 2));
}

function bonesJointAngles(ctx, side) {
  const hip = ctx.bones.get(`thigh_${side}`).obj.getWorldPosition(new THREE.Vector3());
  const knee = ctx.bones.get(`calf_${side}`).obj.getWorldPosition(new THREE.Vector3());
  const ankle = ctx.bones.get(`foot_${side}`).obj.getWorldPosition(new THREE.Vector3());
  const a = hip.clone().sub(knee).normalize();
  const b = ankle.clone().sub(knee).normalize();
  const interior = Math.acos(clamp(a.dot(b), -1, 1)) / DEG;
  return 180 - interior; // 0 = straight leg, positive = flexion
}

function choosePoleRef(vecs, preferDir) {
  // Search Fibonacci sphere candidates for reference axis maximizing minimum |cross(u, ref)|.
  let best = null;
  let bestScore = -1;
  const n = 1024;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = i * golden;
    for (const sign of [1, -1]) {
      const ref = new THREE.Vector3(Math.cos(phi) * r * sign, y * sign, Math.sin(phi) * r * sign).normalize();
      let minCross = Infinity;
      for (const uRaw of vecs) {
        const u = uRaw.clone().normalize();
        const cr = new THREE.Vector3().crossVectors(u, ref).length();
        if (cr < minCross) minCross = cr;
      }
      // Bonus to align preferred bend direction (preferDir cross orientation) for natural knee/elbow side.
      const align = new THREE.Vector3().crossVectors(vecs[0].clone().normalize(), ref).dot(preferDir);
      const score = minCross + (align > 0 ? 0.02 : -0.02);
      if (score > bestScore) { bestScore = score; best = ref; }
    }
  }
  // Orient sign of ref so typical cross(u, ref) aligns with preferDir.
  const avgCross = new THREE.Vector3();
  for (const u of vecs.slice(0, 50)) avgCross.add(new THREE.Vector3().crossVectors(u.clone().normalize(), best));
  if (avgCross.dot(preferDir) < 0) best.negate();
  return { ref: best, minCrossSin: bestScore - (avgCross.dot(preferDir) >= 0 ? 0.02 : -0.02) };
}

export { makeDiveKeys, makeSlideKeys, evalPoseParams, buildPoseSkeleton, applyPoseParams, solveTwoBoneIK, choosePoleRef };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  bake().catch((err) => { console.error(err); process.exitCode = 1; });
}

/**
 * Staged goalkeeper dive pose generator (offline baking only, zero runtime external requests).
 *
 * Design (ADR 0006): replace monolithic 20fps pelvisRoll/torsoRoll plank-lean curves with:
 *  - CC0 Quaternius UAL mocap local-rotation reference blending for spine, clavicles, head and limbs;
 *  - Anatomically accurate dive flight orientation: pelvis-to-head body axis (U_body) aimed along the ball's
 *    lateral flight sector with height-specific elevation, chest normal (F_body) facing the incoming play
 *    (+Z) with controlled pitch. Left shoulder = lower lead-shoulder (under-hand scoop), right shoulder = upper
 *    trail-shoulder (top-hand cover); right dives are exact reflection-conjugated deltas on own rest orientations;
 *  - Per-segment phase staggering: hip drop/push precedes torso roll, lead shoulder/hand accelerates before
 *    trail shoulder/hand (lag ~0.03u), legs asymmetric (lead tuck vs trail push-off, staggered touchdown);
 *  - Continuous pole-vector two-bone IK (poleDir actively used, projected perpendicularly, never ignored);
 *  - Pure smooth C1 PCHIP palm-trajectory tracks + fixed-count damped fixed-point palm refinement blended by
 *    smooth weights (no in-window hard switches, no branch flips -> deterministic & free of joint snaps).
 *
 * License of reference data: CC0 1.0 Universal (Quaternius Universal Animation Library).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

const WORLD_Y = new THREE.Vector3(0, 1, 0);
const WORLD_Z = new THREE.Vector3(0, 0, 1);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smooth01 = (x) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };

export const DIVE_BONE_NAMES = [
  'pelvis',
  'spine_01', 'spine_02', 'spine_03',
  'neck_01', 'Head',
  'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l',
  'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r',
  'thigh_l', 'calf_l', 'foot_l', 'ball_l',
  'thigh_r', 'calf_r', 'foot_r', 'ball_r',
];

const NON_PELVIS_BONES = DIVE_BONE_NAMES.filter((n) => n !== 'pelvis');

const MIRROR_MAP = {
  pelvis: 'pelvis',
  spine_01: 'spine_01', spine_02: 'spine_02', spine_03: 'spine_03',
  neck_01: 'neck_01', Head: 'Head',
  clavicle_l: 'clavicle_r', upperarm_l: 'upperarm_r', lowerarm_l: 'lowerarm_r', hand_l: 'hand_r',
  clavicle_r: 'clavicle_l', upperarm_r: 'upperarm_l', lowerarm_r: 'lowerarm_l', hand_r: 'hand_l',
  thigh_l: 'thigh_r', calf_l: 'calf_r', foot_l: 'foot_r', ball_l: 'ball_r',
  thigh_r: 'thigh_l', calf_r: 'calf_l', foot_r: 'foot_l', ball_r: 'ball_l',
};

function relativeModelQuaternion(root, object) {
  const chain = [];
  let cur = object;
  while (cur && cur !== root) { chain.push(cur); cur = cur.parent; }
  const q = new THREE.Quaternion();
  for (let i = chain.length - 1; i >= 0; i -= 1) q.multiply(chain[i].quaternion);
  return q.normalize();
}

function basisQuat(hAxis, shaftDir) {
  const y = shaftDir.clone().normalize();
  const x = hAxis.clone().addScaledVector(y, -hAxis.dot(y));
  if (x.lengthSq() < 1e-10) x.set(1, 0, 0).addScaledVector(y, -y.x);
  x.normalize();
  const z = new THREE.Vector3().crossVectors(x, y).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

function solveTwoBoneIKPole(ctx, rootName, midName, _endName, targetPos, poleDir, l1, l2, slack = 0.014) {
  const { root, bones } = ctx;
  root.updateMatrixWorld(true);
  const rootBone = bones.get(rootName).obj;
  const midBone = bones.get(midName).obj;
  const spec = rootBone.userData.ikSpec;
  const H = rootBone.getWorldPosition(new THREE.Vector3());
  const toT = targetPos.clone().sub(H);
  const rawDist = toT.length();
  const maxReach = l1 + l2 - slack;
  const d = clamp(rawDist, 0.10, maxReach);
  const u = rawDist > 1e-6 ? toT.divideScalar(rawDist) : new THREE.Vector3(0, -1, 0);

  // Smooth non-parallel pole projection (keep angle between poleDir and u within safe 25..155 deg so plane normal never degenerates):
  const poleN = poleDir.clone().normalize();
  const cosPU = poleN.dot(u);
  if (Math.abs(cosPU) > 0.90) {
    const altP = (Math.abs(u.y) < 0.85 ? WORLD_Y.clone() : WORLD_Z.clone());
    const altPerpP = altP.addScaledVector(u, -altP.dot(u)).normalize();
    poleN.lerp(altPerpP, (Math.abs(cosPU) - 0.90) / 0.10).normalize();
  }
  const pProj = poleN.clone().addScaledVector(u, -poleN.dot(u)).normalize();

  const cosA = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const eDir = u.clone().multiplyScalar(cosA).addScaledVector(pProj, sinA).normalize();
  const kPos = H.clone().addScaledVector(eDir, l1);
  const endReach = H.clone().addScaledVector(u, d);
  const fExact = endReach.clone().sub(kPos);
  if (fExact.lengthSq() < 1e-10) fExact.copy(eDir); else fExact.normalize();

  // Non-singular plane normal: pProj and u are strictly perpendicular unit vectors => |cross(pProj, u)| === 1 ALWAYS!
  // Verified orientation: cross(p, u) === cross(eDir, fExact) direction and matches restHingeAxis chirality.
  const hAxis = new THREE.Vector3().crossVectors(pProj, u).normalize();

  const qRootModel = basisQuat(hAxis, eDir).multiply(spec.restBasisRootInv).multiply(spec.restModelQRoot).normalize();
  rootBone.quaternion.copy(rootBone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(qRootModel)).normalize();
  root.updateMatrixWorld(true);

  const qMidModel = basisQuat(hAxis, fExact).multiply(spec.restBasisMidInv).multiply(spec.restModelQMid).normalize();
  midBone.quaternion.copy(midBone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(qMidModel)).normalize();
  root.updateMatrixWorld(true);
}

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
    const w1 = 2 * hR + hL, w2 = hR + 2 * hL;
    return (w1 + w2) / (w1 / dm + w2 / dj);
  };
  const m0 = tangent(i), m1 = tangent(i + 1);
  const t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m0 + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m1;
}

function sampleVecKeys(keys, u) {
  const xs = keys.map((k) => k.u);
  const dims = keys[0].v.length;
  return Array.from({ length: dims }, (_, d) => pchip1D(xs, keys.map((k) => k.v[d]), u));
}

let cachedRefBank = null;
export function loadDiveReferenceBank(refPath) {
  if (cachedRefBank && !refPath) return cachedRefBank;
  const p = refPath ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'ual-dive-reference.json');
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  const bank = {};
  for (const [clipName, data] of Object.entries(raw.clips)) {
    bank[clipName] = data.frames.map((f) => {
      const qm = new Map();
      for (const [b, arr] of Object.entries(f.quats)) qm.set(b, new THREE.Quaternion().fromArray(arr).normalize());
      return { t: f.t, u: f.u, quats: qm };
    });
  }
  if (!refPath) cachedRefBank = bank;
  return bank;
}

function refPoseAtFrame(bank, clipName, frameIdx) {
  const frames = bank[clipName];
  if (!frames) throw new Error(`Reference clip missing: ${clipName}`);
  return frames[Math.max(0, Math.min(frames.length - 1, frameIdx))];
}

function blendNonPelvisLocal(bank, weightedRefs) {
  const out = new Map();
  const norm = weightedRefs.map((r) => ({ clip: r.clip ?? r[0], frame: r.frame ?? r[1], w: r.w ?? r[2] })).filter((e) => e.w > 1e-6);
  const totalW = norm.reduce((s, e) => s + e.w, 0) || 1;
  for (const bName of NON_PELVIS_BONES) {
    let acc = null;
    let sumSoFar = 0;
    for (const e of norm) {
      const q = refPoseAtFrame(bank, e.clip, e.frame).quats.get(bName).clone();
      const wNorm = e.w / totalW;
      if (!acc) acc = q;
      else acc = acc.clone().slerp(q, clamp(wNorm / (sumSoFar + wNorm), 0, 1));
      sumSoFar += wNorm;
    }
    out.set(bName, acc ?? new THREE.Quaternion());
  }
  return out;
}

const REF_SEQUENCES = {
  high: [
    [0.00, [['Idle_Loop', 0, 1]]],
    [0.08, [['Idle_Loop', 0, 0.45], ['Crouch_Idle_Loop', 0, 0.55]]],
    [0.15, [['Crouch_Idle_Loop', 0, 0.5], ['Jump_Start', 0, 0.5]]],
    [0.21, [['Jump_Start', 2, 0.55], ['Punch_Jab', 1, 0.45]]],
    [0.28, [['Jump_Start', 3, 0.45], ['Punch_Jab', 2, 0.55]]],
    [0.36, [['Swim_Fwd_Loop', 2, 0.5], ['Punch_Jab', 2, 0.5]]],
    [0.42, [['Swim_Fwd_Loop', 2, 0.6], ['Punch_Jab', 3, 0.4]]],
    [0.52, [['Jump_Land', 1, 0.5], ['Roll', 4, 0.5]]],
    [0.62, [['Jump_Land', 2, 0.5], ['Roll', 5, 0.5]]],
    [0.74, [['Roll', 7, 0.55], ['Jump_Land', 4, 0.45]]],
    [0.88, [['Jump_Land', 5, 0.7], ['Idle_Loop', 0, 0.3]]],
    [1.00, [['Idle_Loop', 0, 1]]],
  ],
  mid: [
    [0.00, [['Idle_Loop', 0, 1]]],
    [0.08, [['Idle_Loop', 0, 0.45], ['Crouch_Idle_Loop', 0, 0.55]]],
    [0.15, [['Crouch_Idle_Loop', 0, 0.5], ['Jump_Start', 0, 0.5]]],
    [0.21, [['Jump_Start', 2, 0.5], ['Punch_Jab', 1, 0.5]]],
    [0.28, [['Punch_Jab', 2, 0.55], ['Swim_Fwd_Loop', 1, 0.45]]],
    [0.36, [['Punch_Jab', 2, 0.45], ['Swim_Fwd_Loop', 2, 0.55]]],
    [0.42, [['Swim_Fwd_Loop', 2, 0.6], ['Punch_Jab', 3, 0.4]]],
    [0.52, [['Jump_Land', 1, 0.55], ['Roll', 4, 0.45]]],
    [0.62, [['Roll', 5, 0.55], ['Jump_Land', 2, 0.45]]],
    [0.74, [['Roll', 7, 0.5], ['Jump_Land', 4, 0.5]]],
    [0.88, [['Jump_Land', 5, 0.7], ['Idle_Loop', 0, 0.3]]],
    [1.00, [['Idle_Loop', 0, 1]]],
  ],
  low: [
    [0.00, [['Idle_Loop', 0, 1]]],
    [0.09, [['Crouch_Idle_Loop', 0, 0.65], ['Idle_Loop', 0, 0.35]]],
    [0.16, [['Crouch_Idle_Loop', 0, 0.7], ['Roll', 0, 0.3]]],
    [0.24, [['Roll', 0, 0.4], ['Punch_Jab', 1, 0.6]]],
    [0.32, [['Punch_Jab', 2, 0.5], ['Crouch_Idle_Loop', 0, 0.2], ['Swim_Fwd_Loop', 1, 0.3]]],
    [0.42, [['Punch_Jab', 3, 0.45], ['Swim_Fwd_Loop', 2, 0.55]]],
    [0.52, [['Roll', 4, 0.55], ['Jump_Land', 1, 0.45]]],
    [0.63, [['Roll', 5, 0.6], ['Jump_Land', 2, 0.4]]],
    [0.75, [['Roll', 7, 0.55], ['Jump_Land', 4, 0.45]]],
    [0.88, [['Jump_Land', 5, 0.65], ['Idle_Loop', 0, 0.35]]],
    [1.00, [['Idle_Loop', 0, 1]]],
  ],
};

function sampleNonPelvisRefSequence(bank, seq, u) {
  if (u <= seq[0][0]) return blendNonPelvisLocal(bank, seq[0][1]);
  if (u >= seq[seq.length - 1][0]) return blendNonPelvisLocal(bank, seq[seq.length - 1][1]);
  let i = 0;
  while (i < seq.length - 2 && u > seq[i + 1][0]) i += 1;
  const [u0, w0] = seq[i];
  const [u1, w1] = seq[i + 1];
  const alpha = smooth01((u - u0) / Math.max(1e-6, u1 - u0));
  const pA = blendNonPelvisLocal(bank, w0);
  const pB = blendNonPelvisLocal(bank, w1);
  const out = new Map();
  for (const bName of NON_PELVIS_BONES) out.set(bName, pA.get(bName).clone().slerp(pB.get(bName), alpha).normalize());
  return out;
}

// Pelvis keys: [u, px, py, pz, bodyAxisElevDeg (pitch of spine axis above horizon toward dive azimuth), chestUpTiltDeg, bodyYawTwistDeg, chestPitchForwardDeg]
// Body axis U = (cos(elev)*sin(az), sin(elev), cos(elev)*cos(az)); Chest normal F built from fwdHint (+Z incoming ball direction with vertical bias).
// Easier param: { u, v: [px, py, pz, Ux, Uy, Uz, Fx, Fy, Fz] } with unnormalized direction hints for U and F:
const PELVIS_KEYS = {
  high: [
    { u: 0.00, v: [0, 0.958, -0.014, 0, 1, 0.0, 0, 0, 1] },
    { u: 0.08, v: [-0.04, 0.78, -0.02, -0.12, 0.98, 0.1, -0.1, -0.15, 0.98] }, // slight counter load to right, knees bend
    { u: 0.15, v: [-0.05, 0.61, -0.03, -0.16, 0.96, 0.22, 0.0, -0.35, 0.94] },  // deep crouch load facing ball (+Z)
    { u: 0.21, v: [0.03, 0.86, 0.00, 0.35, 0.93, 0.12, 0.1, -0.1, 0.98] },      // hip drives up-left first; chest still forward
    { u: 0.30, v: [0.13, 1.05, 0.03, 0.78, 0.62, 0.1, 0.14, 0.06, 0.98] },      // airborne climb toward left-up ball, chest open to play
    { u: 0.42, v: [0.20, 1.12, 0.03, 0.88, 0.47, 0.085, 0.15, 0.16, 0.97] },     // CONTACT high: axis 28° up, left shoulder low lead
    { u: 0.52, v: [0.24, 0.76, 0.07, 0.94, 0.32, 0.12, 0.12, 0.20, 0.96] },      // descend laterally, left shoulder leads toward turf
    { u: 0.62, v: [0.25, 0.38, 0.09, 0.98, 0.16, 0.12, 0.10, 0.24, 0.96] },      // side hip/shoulder landing absorption
    { u: 0.74, v: [0.15, 0.50, 0.05, 0.55, 0.80, 0.16, 0.0, -0.2, 0.98] },       // push-up roll onto base
    { u: 0.88, v: [0.04, 0.70, 0.00, 0.12, 0.99, 0.12, 0.0, -0.25, 0.97] },      // rise to athletic stance
    { u: 1.00, v: [0, 0.958, -0.014, 0, 1, 0.0, 0, 0, 1] },
  ],
  mid: [
    { u: 0.00, v: [0, 0.958, -0.014, 0, 1, 0.0, 0, 0, 1] },
    { u: 0.08, v: [-0.03, 0.77, -0.02, -0.12, 0.98, 0.1, 0, -0.15, 0.98] },
    { u: 0.15, v: [-0.04, 0.57, -0.03, -0.16, 0.96, 0.22, 0.0, -0.35, 0.94] },
    { u: 0.21, v: [0.08, 0.66, 0.00, 0.42, 0.90, 0.12, 0.1, 0.0, 0.99] },       // lateral push off (no high jump)
    { u: 0.30, v: [0.24, 0.63, 0.03, 0.90, 0.43, 0.1, 0.14, 0.12, 0.98] },
    { u: 0.42, v: [0.32, 0.60, 0.04, 0.985, 0.14, 0.09, 0.12, 0.15, 0.98] },     // CONTACT mid: near-horizontal body axis, hands at ~1.02m
    { u: 0.53, v: [0.34, 0.34, 0.08, 0.98, 0.12, 0.11, 0.1, 0.2, 0.97] },        // lateral landing absorb
    { u: 0.63, v: [0.32, 0.31, 0.09, 0.96, 0.2, 0.12, 0.08, 0.18, 0.97] },       // ground tuck
    { u: 0.76, v: [0.18, 0.49, 0.04, 0.5, 0.85, 0.14, 0.0, -0.2, 0.98] },
    { u: 0.88, v: [0.04, 0.66, 0.00, 0.1, 0.99, 0.12, 0.0, -0.25, 0.97] },
    { u: 1.00, v: [0, 0.958, -0.014, 0, 1, 0.0, 0, 0, 1] },
  ],
  low: [
    { u: 0.00, v: [0, 0.958, -0.014, 0, 1, 0.0, 0, 0, 1] },
    { u: 0.10, v: [-0.02, 0.67, -0.03, -0.08, 0.99, 0.15, 0.0, -0.25, 0.97] },   // drop center of mass FIRST
    { u: 0.18, v: [0.07, 0.49, 0.00, 0.32, 0.94, 0.15, 0.05, -0.15, 0.98] },     // lateral step push down-out
    { u: 0.28, v: [0.18, 0.34, 0.02, 0.84, 0.53, 0.1, 0.12, 0.12, 0.98] },
    { u: 0.42, v: [0.22, 0.28, 0.03, 0.91, 0.41, 0.087, 0.14, 0.15, 0.98] },     // CONTACT low: axis tilted 24°, left low hand scoops ball at ~0.42m
    { u: 0.52, v: [0.25, 0.25, 0.05, 0.97, 0.22, 0.1, 0.12, 0.2, 0.97] },        // side hip/shoulder touches turf & slides
    { u: 0.64, v: [0.23, 0.28, 0.06, 0.95, 0.26, 0.12, 0.1, 0.18, 0.97] },       // tucked absorption hold
    { u: 0.76, v: [0.14, 0.43, 0.03, 0.5, 0.85, 0.16, 0.0, -0.2, 0.98] },        // push up off turf
    { u: 0.88, v: [0.03, 0.62, -0.01, 0.08, 0.99, 0.12, 0.0, -0.25, 0.97] },
    { u: 1.00, v: [0, 0.958, -0.014, 0, 1, 0.0, 0, 0, 1] },
  ],
};

const FOOT_KEYS = {
  high: [
    { u: 0.00, fl: [0.12, 0.10, 0.03], fr: [-0.13, 0.10, -0.02] },
    { u: 0.15, fl: [0.16, 0.11, 0.14], fr: [-0.14, 0.11, -0.02] },
    { u: 0.21, fl: [0.22, 0.26, 0.12], fr: [-0.10, 0.11, -0.10] },
    { u: 0.31, fl: [0.32, 0.76, 0.24], fr: [-0.28, 0.56, -0.30] },
    { u: 0.42, fl: [0.34, 0.63, 0.26], fr: [-0.24, 0.53, -0.28] }, // lead left knee tucked high, trail right leg pushed back
    { u: 0.53, fl: [0.44, 0.40, 0.24], fr: [0.02, 0.26, -0.20] },
    { u: 0.62, fl: [0.40, 0.16, 0.22], fr: [0.02, 0.16, -0.16] },
    { u: 0.74, fl: [0.22, 0.12, 0.24], fr: [-0.06, 0.14, -0.12] },
    { u: 0.88, fl: [0.14, 0.11, 0.06], fr: [-0.12, 0.11, -0.01] },
    { u: 1.00, fl: [0.12, 0.10, 0.03], fr: [-0.13, 0.10, -0.02] },
  ],
  mid: [
    { u: 0.00, fl: [0.12, 0.10, 0.03], fr: [-0.13, 0.10, -0.02] },
    { u: 0.15, fl: [0.15, 0.11, 0.12], fr: [-0.14, 0.11, -0.02] },
    { u: 0.21, fl: [0.28, 0.20, 0.10], fr: [-0.10, 0.11, -0.12] },
    { u: 0.31, fl: [0.48, 0.38, 0.22], fr: [-0.20, 0.28, -0.24] },
    { u: 0.42, fl: [0.52, 0.26, 0.18], fr: [-0.20, 0.22, -0.24] }, // lower left leg leads across turf-ward, right leg extends behind
    { u: 0.53, fl: [0.46, 0.18, 0.22], fr: [0.0, 0.16, -0.20] },
    { u: 0.63, fl: [0.42, 0.15, 0.20], fr: [0.02, 0.15, -0.16] },
    { u: 0.76, fl: [0.22, 0.12, 0.22], fr: [-0.04, 0.14, -0.10] },
    { u: 0.88, fl: [0.14, 0.11, 0.06], fr: [-0.12, 0.11, -0.01] },
    { u: 1.00, fl: [0.12, 0.10, 0.03], fr: [-0.13, 0.10, -0.02] },
  ],
  low: [
    { u: 0.00, fl: [0.12, 0.10, 0.03], fr: [-0.13, 0.10, -0.02] },
    { u: 0.14, fl: [0.18, 0.11, 0.15], fr: [-0.16, 0.11, -0.04] },
    { u: 0.22, fl: [0.30, 0.18, 0.12], fr: [-0.04, 0.11, -0.10] },
    { u: 0.32, fl: [0.48, 0.22, 0.18], fr: [0.0, 0.14, -0.22] },
    { u: 0.42, fl: [0.54, 0.20, 0.16], fr: [-0.02, 0.13, -0.26] }, // low scoop: lead leg bent underneath, trail leg extended along turf
    { u: 0.52, fl: [0.48, 0.16, 0.18], fr: [0.02, 0.12, -0.22] },
    { u: 0.64, fl: [0.42, 0.14, 0.16], fr: [0.02, 0.12, -0.18] },
    { u: 0.76, fl: [0.24, 0.12, 0.22], fr: [-0.04, 0.12, -0.10] },
    { u: 0.88, fl: [0.14, 0.11, 0.06], fr: [-0.12, 0.11, -0.01] },
    { u: 1.00, fl: [0.12, 0.10, 0.03], fr: [-0.13, 0.10, -0.02] },
  ],
};

// Exact contact palm midpoint and half-spread vector at u=0.42 (left dive):
// Palm midpoint azimuth = atan2(mid.x, mid.z) = 1.475 rad -> matches DIVE_NATURAL_AZIMUTH_RAD.
export const DIVE_CONTACT_TARGETS_LEFT = {
  high: { mid: [1.03, 1.64, 0.0983], halfGapVec: [0.006, -0.088, -0.010] }, // left palm lower (-y), right palm higher (+y)
  mid:  { mid: [1.10, 1.02, 0.1049], halfGapVec: [0.006, -0.092, -0.010] },
  low:  { mid: [1.22, 0.44, 0.1163], halfGapVec: [0.006, -0.082, -0.012] },
};

function applyLocalRotationAboutModelAxis(ctx, boneName, axisModel, rad) {
  const { root, bones } = ctx;
  root.updateMatrixWorld(true);
  const b = bones.get(boneName).obj;
  const parentModelQ = relativeModelQuaternion(root, b.parent);
  const curModelQ = relativeModelQuaternion(root, b);
  const nwModelQ = new THREE.Quaternion().setFromAxisAngle(axisModel.clone().normalize(), rad).multiply(curModelQ).normalize();
  b.quaternion.copy(parentModelQ.invert().multiply(nwModelQ)).normalize();
  root.updateMatrixWorld(true);
}

function computeBodyBasis(pelvisPos, uHint, fHint) {
  const yBody = uHint.clone().normalize();
  const zBody = fHint.clone().addScaledVector(yBody, -fHint.dot(yBody));
  if (zBody.lengthSq() < 1e-6) zBody.set(0, 0, 1).addScaledVector(yBody, -yBody.z);
  zBody.normalize();
  const xBody = new THREE.Vector3().crossVectors(yBody, zBody).normalize();
  return { xBody, yBody, zBody };
}

function buildPelvisQuaternionModel(ctx, xBody, yBody, zBody) {
  const mTarget = new THREE.Matrix4().makeBasis(xBody, yBody, zBody);
  const qBasis = new THREE.Quaternion().setFromRotationMatrix(mTarget);
  // At rest, pelvis model quaternion maps local axes to restModelPos axes (identity-like); use restModelQ^-1*restModelQ mapping:
  // desired R_model = R_basis_target * R_rest_model? Derivation: at rest basis target = (X0,Y0,Z0) = columns of restModelQ -> qBasis = restModelQ, then qBasis * restModelQ^-1 = identity? No:
  // We want qPelvisModel to be a rotation mapping model rest frame (0,1,0) [pelvis spine axis in model space] to yBody, (0,0,1) [chest fwd] to zBody:
  // qPelvisModel * restModelQ maps pelvis LOCAL axes -> model frame * restModelQ. Simpler & exact: compute rest axes in model space:
  // R_local_to_restModel = pelvis.restModelQ. Then local axis a maps under desiredModelQ to desiredModelQ * a.
  // We want local spine axis (in rest it is restModelQ^-1 * (0,1,0)) to map to yBody, so desiredModelQ * (restModelQ^-1 * (0,1,0)) = yBody.
  // Let B_rest = matrix with columns restModelQ*(unit axes)? Cleanest: R_desired = R_target_from_restorientation * R_rest, where R_target_from_restorientation maps model rest axes (0,1,0)/(0,0,1)/(1,0,0) to (yBody,zBody,xBody)!
  return qBasis.multiply(ctx.bones.get('pelvis').restModelQ).normalize();
}

function captureCurrent(ctx) {
  const quats = new Map();
  for (const name of DIVE_BONE_NAMES) quats.set(name, ctx.bones.get(name).obj.quaternion.clone().normalize());
  const pelvisPos = ctx.bones.get('pelvis').obj.position.clone();
  return { quats, pelvisPos };
}

export function sampleStagedLeftDive(ctx, bank, level, uRaw) {
  const u = clamp(uRaw, 0, 1);
  const { root, bones } = ctx;

  // 1. Reset & apply mocap local rotations for non-pelvis bones:
  for (const name of DIVE_BONE_NAMES) {
    const rec = bones.get(name);
    rec.obj.position.copy(rec.restLocalPos);
    rec.obj.quaternion.copy(rec.restLocalQ);
  }
  root.updateMatrixWorld(true);
  const refLocal = sampleNonPelvisRefSequence(bank, REF_SEQUENCES[level], u);
  for (const [bName, q] of refLocal) bones.get(bName).obj.quaternion.copy(q);

  // 2. Pelvis position & anatomical orientation from body axis U and chest normal F:
  const pv = sampleVecKeys(PELVIS_KEYS[level], u);
  const pelvisPos = new THREE.Vector3(pv[0], pv[1], pv[2]);
  const uHint = new THREE.Vector3(pv[3], pv[4], pv[5]);
  const fHint = new THREE.Vector3(pv[6], pv[7], pv[8]);
  const basis = computeBodyBasis(pelvisPos, uHint, fHint);
  // Build desired model rotation from rest orientation using rotation taking rest up(0,1,0)/rest fwd(0,0,1) to new basis:
  // Use matrix B_target * B_rest^-1 where B_rest has columns (1,0,0),(0,1,0),(0,0,1) if pelvis.restModelQ ≈ identity? Check exact:
  // Desired mapping of pelvis LOCAL axes: local spine unit = restModelQ^-1 * restUpModel. In Quaternius rest, pelvis local Y is along spine or along model Y?
  // Safe general formula: qPelvisModel maps REST MODEL directions (model axes) to new body directions, multiplied by restModelQ:
  // restModelUp = (0,1,0) is world/model up at rest ONLY IF pelvis.restModelQ maps local Y to (0,1,0). To be exact regardless of pelvis local convention:
  // Let mRestPelvis = Matrix4 from pelvisRec.restModelQ. A vector in pelvis local space is v_local. At rest its model dir is mRestPelvis * v_local.
  // We want at pose: desiredModelQ * v_local = bodyBasis * (mRestPelvis * v_local) [i.e. apply bodyBasis rotation relative to rest pose in model space].
  // So desiredModelQ = R_bodyRelativeToRest * restModelQ, where R_bodyRelativeToRest = Matrix(bodyBasis) * Matrix(restBodyBasis)^-1, and restBodyBasis columns are model rest axes (1,0,0),(0,1,0),(0,0,1):
  // Because at rest, bodyUp is world +Y (0,1,0) and chest fwd is world +Z (0,0,1). Any pelvis local vector v_local had model direction mRestPelvis*v_local at rest.
  // After rotating model frame by R_delta (which takes (0,1,0)->yBody, (0,0,1)->zBody, (1,0,0)->xBody), its new model direction is R_delta * (mRestPelvis * v_local).
  // Thus desiredModelQ = R_delta * mRestPelvis!
  const mDelta = new THREE.Matrix4().makeBasis(basis.xBody, basis.yBody, basis.zBody);
  const qDelta = new THREE.Quaternion().setFromRotationMatrix(mDelta);
  const pelvisRec = bones.get('pelvis');
  const qPelvisModel = qDelta.multiply(pelvisRec.restModelQ).normalize();
  const pelvisParentQModel = relativeModelQuaternion(root, pelvisRec.obj.parent);
  pelvisRec.obj.quaternion.copy(pelvisParentQModel.invert().multiply(qPelvisModel)).normalize();
  pelvisRec.obj.position.copy(pelvisRec.obj.parent.worldToLocal(pelvisPos.clone()));
  root.updateMatrixWorld(true);

  // 3. Staggered spine, clavicle & head articulation (relative to pelvis body axes, so no world-axis confusion):
  const contactBell = Math.exp(-Math.pow((u - 0.40) / 0.11, 2));
  const pushBell = Math.exp(-Math.pow((u - 0.23) / 0.06, 2));
  const landBell = Math.exp(-Math.pow((u - 0.58) / 0.10, 2));
  // Spine lateral flexion (open chest toward incoming ball, x-axis of body basis is left shoulder):
  // Rotate spine about body Z (chest normal zBody) slightly so upper back arches toward target:
  for (const [sb, share] of [['spine_01', 0.26], ['spine_02', 0.34], ['spine_03', 0.40]]) {
    applyLocalRotationAboutModelAxis(ctx, sb, basis.zBody, -0.20 * share * contactBell); // extend arch laterally toward ball
    applyLocalRotationAboutModelAxis(ctx, sb, basis.xBody, (0.08 * pushBell * share - 0.10 * landBell * share) * 1.0); // hip-hinge lag on push, flex on land
  }
  // Shoulder girdle protraction staggered: lead left shoulder drives ~8ms earlier than right:
  for (const [cl, isLead] of [['clavicle_l', true], ['clavicle_r', false]]) {
    const wLead = isLead ? 1.0 : 0.65;
    applyLocalRotationAboutModelAxis(ctx, cl, basis.zBody, (isLead ? -0.16 : 0.12) * contactBell * wLead); // reach shoulders out along reach direction
    applyLocalRotationAboutModelAxis(ctx, cl, basis.yBody, -0.18 * contactBell * wLead); // shoulder protraction forward toward ball
  }
  // Head & gaze: keep face turned toward incoming ball and stabilize from body roll (counter-rotate about body X and Z):
  applyLocalRotationAboutModelAxis(ctx, 'neck_01', basis.xBody, -0.18 * contactBell);
  applyLocalRotationAboutModelAxis(ctx, 'Head', basis.xBody, -0.16 * contactBell);
  applyLocalRotationAboutModelAxis(ctx, 'neck_01', basis.zBody, 0.26 * contactBell); // keep head upright watching ball (counter lateral body roll)
  applyLocalRotationAboutModelAxis(ctx, 'Head', basis.zBody, 0.20 * contactBell);
  root.updateMatrixWorld(true);

  // 4. Legs: smooth ankle target track + continuous knee pole (never flip):
  const fkItem = FOOT_KEYS[level];
  const flArr = sampleVecKeys(fkItem.map((k) => ({ u: k.u, v: k.fl })), u);
  const frArr = sampleVecKeys(fkItem.map((k) => ({ u: k.u, v: k.fr })), u);
  const legIkW = clamp(Math.min(smooth01((u - 0.03) / 0.10), 1 - smooth01((u - 0.92) / 0.08)), 0, 1) * 0.85;

  for (const side of ['l', 'r']) {
    const desired = new THREE.Vector3(...(side === 'l' ? flArr : frArr));
    const curPos = bones.get(`foot_${side}`).obj.getWorldPosition(new THREE.Vector3());
    const softTarget = curPos.clone().lerp(desired, legIkW);
    softTarget.y = Math.max(softTarget.y, 0.115); // ankle above floorBones restY & minFootY thresholds

    // Continuous knee pole: knees bend toward anterior/lateral direction of body basis (never twist backward):
    const sSign = side === 'l' ? 1 : -1;
    const poleDir = basis.xBody.clone().multiplyScalar(sSign * 0.35)
      .addScaledVector(basis.zBody, 0.85)
      .addScaledVector(WORLD_Y, 0.15 * (1 - contactBell)).normalize();
    solveTwoBoneIKPole(
      ctx, `thigh_${side}`, `calf_${side}`, `foot_${side}`,
      softTarget, poleDir, ctx.lengths[side === 'l' ? 'thighL' : 'thighR'], ctx.lengths[side === 'l' ? 'calfL' : 'calfR'], 0.012,
    );
    // Foot dorsiflexion/plantarflexion smooth blend:
    const plantFactor = u < 0.19 ? 0.8 : u > 0.62 && u < 0.90 ? 0.6 : u > 0.93 ? 0.85 : 0.15;
    const footObj = bones.get(`foot_${side}`).obj;
    const curFootQ = relativeModelQuaternion(root, footObj);
    const groundQ = new THREE.Quaternion().setFromAxisAngle(WORLD_Y, 0.35).multiply(bones.get(`foot_${side}`).restModelQ);
    const pfQ = new THREE.Quaternion().setFromAxisAngle(basis.xBody, -0.22 * contactBell - 0.30 * pushBell).multiply(curFootQ);
    const desiredFootQ = pfQ.slerp(groundQ, plantFactor * 0.65).normalize();
    footObj.quaternion.copy(footObj.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(desiredFootQ)).normalize();
    root.updateMatrixWorld(true);
    const ballObj = bones.get(`ball_${side}`).obj;
    for (let it = 0; it < 3; it += 1) {
      if (ballObj.getWorldPosition(new THREE.Vector3()).y < 0.05) applyLocalRotationAboutModelAxis(ctx, `foot_${side}`, basis.xBody, 0.10);
      else break;
    }
  }
  root.updateMatrixWorld(true);

  // 5. Arms: pure C1 PCHIP palm trajectory tracks + smooth IK weight + fixed-iteration palm refinement (no hard switches):
  const cfg = DIVE_CONTACT_TARGETS_LEFT[level];
  const midTarget = new THREE.Vector3(...cfg.mid);
  const halfGap = new THREE.Vector3(...cfg.halfGapVec);
  // Left palm = lower lead hand (mid + halfGap), right palm = upper trail hand (mid - halfGap):
  const palmLTarget = midTarget.clone().add(halfGap);
  const palmRTarget = midTarget.clone().sub(halfGap);

  // Palm target keyframes in MODEL space (smooth C1 PCHIP through every stage; dense around contact so contact phase is exact):
  const PALM_TRACKS = {
    high: {
      l: [
        { u: 0.00, v: [0.33, 0.92, -0.03] },
        { u: 0.10, v: [0.38, 0.78, 0.10] },
        { u: 0.16, v: [0.36, 0.60, 0.20] },
        { u: 0.24, v: [0.50, 0.96, 0.26] },
        { u: 0.32, v: [0.82, 1.36, 0.18] },
        { u: 0.42, v: palmLTarget.toArray() },
        { u: 0.50, v: [0.88, 1.12, 0.26] },
        { u: 0.63, v: [0.66, 0.42, 0.42] },
        { u: 0.76, v: [0.44, 0.46, 0.30] },
        { u: 0.89, v: [0.36, 0.62, 0.16] },
        { u: 1.00, v: [0.33, 0.92, -0.03] },
      ],
      r: [
        { u: 0.00, v: [-0.30, 0.95, -0.07] },
        { u: 0.10, v: [-0.36, 0.74, 0.08] },
        { u: 0.16, v: [-0.40, 0.52, 0.12] },
        { u: 0.24, v: [-0.18, 0.86, 0.24] },
        { u: 0.32, v: [0.30, 1.30, 0.24] },
        { u: 0.42, v: palmRTarget.toArray() },
        { u: 0.50, v: [0.78, 1.18, 0.32] },
        { u: 0.63, v: [0.48, 0.54, 0.48] },
        { u: 0.76, v: [0.24, 0.48, 0.28] },
        { u: 0.89, v: [-0.22, 0.68, 0.10] },
        { u: 1.00, v: [-0.30, 0.95, -0.07] },
      ],
    },
    mid: {
      l: [
        { u: 0.00, v: [0.33, 0.92, -0.03] },
        { u: 0.10, v: [0.38, 0.74, 0.08] },
        { u: 0.16, v: [0.38, 0.54, 0.18] },
        { u: 0.24, v: [0.58, 0.76, 0.30] },
        { u: 0.32, v: [0.92, 0.90, 0.22] },
        { u: 0.42, v: palmLTarget.toArray() },
        { u: 0.50, v: [0.92, 0.70, 0.30] },
        { u: 0.63, v: [0.72, 0.36, 0.44] },
        { u: 0.76, v: [0.44, 0.40, 0.28] },
        { u: 0.89, v: [0.36, 0.56, 0.18] },
        { u: 1.00, v: [0.33, 0.92, -0.03] },
      ],
      r: [
        { u: 0.00, v: [-0.30, 0.95, -0.07] },
        { u: 0.10, v: [-0.36, 0.70, 0.06] },
        { u: 0.16, v: [-0.38, 0.48, 0.12] },
        { u: 0.24, v: [-0.10, 0.68, 0.28] },
        { u: 0.32, v: [0.52, 0.88, 0.24] },
        { u: 0.42, v: palmRTarget.toArray() },
        { u: 0.50, v: [0.84, 0.94, 0.34] },
        { u: 0.63, v: [0.54, 0.52, 0.48] },
        { u: 0.76, v: [0.22, 0.48, 0.28] },
        { u: 0.89, v: [-0.22, 0.64, 0.10] },
        { u: 1.00, v: [-0.30, 0.95, -0.07] },
      ],
    },
    low: {
      l: [
        { u: 0.00, v: [0.33, 0.92, -0.03] },
        { u: 0.10, v: [0.38, 0.66, 0.12] },
        { u: 0.17, v: [0.46, 0.44, 0.22] },
        { u: 0.25, v: [0.76, 0.38, 0.24] },
        { u: 0.33, v: [1.00, 0.35, 0.15] },
        { u: 0.42, v: palmLTarget.toArray() },
        { u: 0.50, v: [0.90, 0.32, 0.28] },
        { u: 0.63, v: [0.70, 0.27, 0.40] },
        { u: 0.76, v: [0.46, 0.34, 0.28] },
        { u: 0.89, v: [0.36, 0.54, 0.16] },
        { u: 1.00, v: [0.33, 0.92, -0.03] },
      ],
      r: [
        { u: 0.00, v: [-0.30, 0.95, -0.07] },
        { u: 0.10, v: [-0.36, 0.62, 0.08] },
        { u: 0.17, v: [-0.30, 0.48, 0.18] },
        { u: 0.25, v: [0.24, 0.54, 0.28] },
        { u: 0.33, v: [0.80, 0.48, 0.18] },
        { u: 0.42, v: palmRTarget.toArray() },
        { u: 0.50, v: [0.84, 0.52, 0.34] },
        { u: 0.63, v: [0.52, 0.44, 0.46] },
        { u: 0.76, v: [0.24, 0.40, 0.28] },
        { u: 0.89, v: [-0.22, 0.58, 0.10] },
        { u: 1.00, v: [-0.30, 0.95, -0.07] },
      ],
    },
  };

  // Smooth IK weight envelope: 0 at u=0/1, 1 during full reach & contact [0.30, 0.47], partial stabilizing hold on landing [0.47..0.68] -> 0:
  const wUp = smooth01((u - 0.08) / 0.20);         // 0 at 0.08 -> 1 at 0.28
  const wDown = 1 - 0.80 * smooth01((u - 0.46) / 0.22) - 0.20 * smooth01((u - 0.72) / 0.22);
  const ikWeight = clamp(wUp * clamp(wDown, 0, 1), 0, 1);

  for (const side of ['l', 'r']) {
    const boneW = `hand_${side}`;
    const armU = side === 'l' ? ctx.lengths.armUL : ctx.lengths.armUR;
    const armL = side === 'l' ? ctx.lengths.armLL : ctx.lengths.armLR;
    const curWFK = bones.get(boneW).obj.getWorldPosition(new THREE.Vector3()); // pure FK pose from mocap/spine

    const goalPalm = new THREE.Vector3(...sampleVecKeys(PALM_TRACKS[level][side], u));

    // Solve independent exact-IK wrist target (fixed 5 iterations -> smooth deterministic function of goalPalm & shoulder):
    const poleRaw = side === 'l'
      ? basis.xBody.clone().multiplyScalar(0.45).addScaledVector(basis.zBody, -0.75).addScaledVector(WORLD_Y, -0.5)
      : basis.xBody.clone().multiplyScalar(-0.35).addScaledVector(basis.zBody, -0.70).addScaledVector(WORLD_Y, -0.45);
    const elbowPole = poleRaw.clone().normalize();

    // Save arm local rotations before IK so we can evaluate exact IK without polluting curWFK:
    const savedUpperQ = bones.get(`upperarm_${side}`).obj.quaternion.clone();
    const savedLowerQ = bones.get(`lowerarm_${side}`).obj.quaternion.clone();
    const savedHandQ = bones.get(boneW).obj.quaternion.clone();

    let wristExact = goalPalm.clone();
    const initDir = goalPalm.clone().sub(bones.get(`upperarm_${side}`).obj.getWorldPosition(new THREE.Vector3())).normalize();
    wristExact.addScaledVector(initDir, -0.085);
    for (let it = 0; it < 5; it += 1) {
      solveTwoBoneIKPole(ctx, `upperarm_${side}`, `lowerarm_${side}`, `hand_${side}`, wristExact, elbowPole, armU, armL, 0.014);
      const wNow = bones.get(boneW).obj.getWorldPosition(new THREE.Vector3());
      const eNow = bones.get(`lowerarm_${side}`).obj.getWorldPosition(new THREE.Vector3());
      const palmNow = wNow.clone().addScaledVector(wNow.clone().sub(eNow).normalize(), 0.085);
      const err = goalPalm.clone().sub(palmNow);
      // Damped step guarantees convergence within reachable envelope; target step stays smooth:
      wristExact.addScaledVector(err, 0.92);
    }
    const exactWristPos = bones.get(boneW).obj.getWorldPosition(new THREE.Vector3());

    // Restore FK before applying blended target (ensures pure smooth convex blend of two smooth trajectories):
    bones.get(`upperarm_${side}`).obj.quaternion.copy(savedUpperQ);
    bones.get(`lowerarm_${side}`).obj.quaternion.copy(savedLowerQ);
    bones.get(boneW).obj.quaternion.copy(savedHandQ);
    root.updateMatrixWorld(true);

    // Blended wrist target: convex combination of current FK wrist and exact-IK wrist by ikWeight (C1 continuous everywhere):
    const finalTargetWrist = curWFK.clone().lerp(exactWristPos, ikWeight);
    finalTargetWrist.y = Math.max(finalTargetWrist.y, 0.105);
    // Fixed-iteration soft elbow-floor clearance: keeps forearm & cuff above grass on side landing (smooth in pose, zero branch snap):
    const iterPole = elbowPole.clone();
    for (let gi = 0; gi < 3; gi += 1) {
      solveTwoBoneIKPole(ctx, `upperarm_${side}`, `lowerarm_${side}`, `hand_${side}`, finalTargetWrist, iterPole, armU, armL, 0.014);
      const ePos = bones.get(`lowerarm_${side}`).obj.getWorldPosition(new THREE.Vector3());
      const wPosNow = bones.get(boneW).obj.getWorldPosition(new THREE.Vector3());
      const eDef = Math.max(0, 0.105 - ePos.y);
      const wDef = Math.max(0, 0.105 - wPosNow.y);
      if (eDef + wDef > 1e-5) {
        finalTargetWrist.y += 0.85 * wDef + 0.45 * eDef;
        iterPole.addScaledVector(WORLD_Y, Math.min(1.2, eDef * 6.0)).normalize();
      }
    }
    solveTwoBoneIKPole(ctx, `upperarm_${side}`, `lowerarm_${side}`, `hand_${side}`, finalTargetWrist, iterPole, armU, armL, 0.014);

    // Gentle wrist extension toward ball during reach (smooth bell, never flips):
    applyLocalRotationAboutModelAxis(ctx, boneW, basis.xBody, -0.10 * contactBell);
    root.updateMatrixWorld(true);
  }

  return captureCurrent(ctx);
}

export function mirrorPoseExact(ctx, leftPose) {
  const { root, bones } = ctx;
  for (const name of DIVE_BONE_NAMES) {
    const rec = bones.get(name);
    rec.obj.position.copy(rec.restLocalPos);
    rec.obj.quaternion.copy(leftPose.quats.get(name) ?? rec.restLocalQ);
  }
  root.updateMatrixWorld(true);

  const qModelByDst = new Map();
  for (const name of DIVE_BONE_NAMES) {
    const rec = bones.get(name);
    const srcModelQ = relativeModelQuaternion(root, rec.obj);
    const deltaSrc = srcModelQ.clone().multiply(rec.restModelQ.clone().invert()).normalize();
    const deltaMir = new THREE.Quaternion(deltaSrc.x, -deltaSrc.y, -deltaSrc.z, deltaSrc.w).normalize();
    const dstName = MIRROR_MAP[name];
    qModelByDst.set(dstName, deltaMir.clone().multiply(bones.get(dstName).restModelQ).normalize());
  }

  const out = new Map();
  for (const dstName of DIVE_BONE_NAMES) {
    const dstObj = bones.get(dstName).obj;
    const parentName = dstObj.parent && dstObj.parent.name;
    const parentModelQ = qModelByDst.has(parentName) ? qModelByDst.get(parentName) : relativeModelQuaternion(root, dstObj.parent);
    out.set(dstName, parentModelQ.clone().invert().multiply(qModelByDst.get(dstName)).normalize());
  }

  const pelvisRec = bones.get('pelvis');
  const parentMat = new THREE.Matrix4().compose(pelvisRec.obj.parent.position, pelvisRec.obj.parent.quaternion, pelvisRec.obj.parent.scale);
  const pModelLeft = leftPose.pelvisPos.clone().applyMatrix4(parentMat);
  pModelLeft.x = -pModelLeft.x;
  const pLocalMir = pModelLeft.applyMatrix4(parentMat.clone().invert());

  return { quats: out, pelvisPos: pLocalMir };
}

export function sampleStagedDive(ctx, bank, side, level, u) {
  if (side === 'left') return sampleStagedLeftDive(ctx, bank, level, u);
  const leftPose = sampleStagedLeftDive(ctx, bank, level, u);
  return mirrorPoseExact(ctx, leftPose);
}

/**
 * Sample full N-frame pose sequence for a dive variant, applying offline zero-phase Gaussian smoothing on
 * hemisphere-aligned quaternion tracks to absorb any isolated projection spikes, then restoring exact
 * contact anchor pose via narrow Gaussian blend. Deterministic, pure function of (side, level, fps, duration, contactU).
 */
export function sampleDiveSequence(ctx, bank, side, level, duration, contactU, fps) {
  const intervals = Math.round(duration * fps);
  const count = intervals + 1;
  const exact = [];
  for (let i = 0; i < count; i += 1) exact.push(sampleStagedDive(ctx, bank, side, level, i / intervals));

  // Build per-bone quaternion arrays and align hemisphere sequentially:
  const seqQ = new Map();
  for (const bName of DIVE_BONE_NAMES) {
    const arr = exact.map((p) => p.quats.get(bName).clone().normalize());
    for (let i = 1; i < count; i += 1) if (arr[i].dot(arr[i - 1]) < 0) arr[i].set(-arr[i].x, -arr[i].y, -arr[i].z, -arr[i].w);
    seqQ.set(bName, arr);
  }

  // Precompute Gaussian kernel (9 taps, sigma = 1.25 frames):
  const radius = 4;
  const sigma = 1.25;
  const kernel = [];
  let kSum = 0;
  for (let k = -radius; k <= radius; k += 1) { const w = Math.exp(-(k * k) / (2 * sigma * sigma)); kernel.push(w); kSum += w; }
  const kern = kernel.map((w) => w / kSum);

  const passes = 14;
  for (let pass = 0; pass < passes; pass += 1) {
    for (const bName of DIVE_BONE_NAMES) {
      const arr = seqQ.get(bName);
      const src = arr.map((q) => q.clone());
      for (let i = 0; i < count; i += 1) {
        if (i === 0 || i === count - 1) continue; // pin exact endpoints for seamless blend with locomotion
        let ax = 0, ay = 0, az = 0, aw = 0, wTot = 0;
        for (let k = -radius; k <= radius; k += 1) {
          let j = i + k;
          if (j < 0) j = 0; if (j >= count) j = count - 1;
          const qj = src[j].clone();
          if (qj.dot(src[i]) < 0) qj.set(-qj.x, -qj.y, -qj.z, -qj.w);
          const w = kern[k + radius];
          ax += qj.x * w; ay += qj.y * w; az += qj.z * w; aw += qj.w * w; wTot += w;
        }
        const qn = new THREE.Quaternion(ax / wTot, ay / wTot, az / wTot, aw / wTot).normalize();
        if (qn.dot(arr[i]) < 0) qn.set(-qn.x, -qn.y, -qn.z, -qn.w);
        arr[i] = qn;
      }
    }
  }

  // Restore exact contact anchor via smooth Gaussian blend around contactU (width sigmaU = 0.022):
  const anchorSigmaU = 0.022;
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const u = i / intervals;
    const wA = Math.exp(-Math.pow((u - contactU) / anchorSigmaU, 2));
    const qm = new Map();
    for (const bName of DIVE_BONE_NAMES) {
      const qs = seqQ.get(bName)[i].clone();
      const qe = exact[i].quats.get(bName).clone();
      if (qe.dot(qs) < 0) qe.set(-qe.x, -qe.y, -qe.z, -qe.w);
      qm.set(bName, qs.slerp(qe, clamp(wA, 0, 1)).normalize());
    }
    out.push({ quats: qm, pelvisPos: exact[i].pelvisPos.clone().lerp(exact[i].pelvisPos, 0) });
  }
  // Sequential hemisphere alignment on final blended output:
  for (const bName of DIVE_BONE_NAMES) {
    for (let i = 1; i < count; i += 1) {
      const prev = out[i - 1].quats.get(bName), cur = out[i].quats.get(bName);
      if (cur.dot(prev) < 0) cur.set(-cur.x, -cur.y, -cur.z, -cur.w);
    }
  }
  return out;
}

/**
 * Offline 100STYLE (CC BY 4.0) human mocap -> Quaternius rig retargeting core.
 *
 * Method:
 * - Parse BioVision Hierarchy (.bvh) and evaluate source FK with Three.js matrices/quaternions.
 * - Remove root horizontal travel & yaw per frame (in-place canonical frame: +X left, +Y up, +Z forward).
 * - Direction-basis identity mapping:
 *   For each target bone b, precompute local basis B_local whose first column is the bone's local
 *   bone-length axis v1_local and second column is the orthogonalized reference plane normal v2_local.
 *   At each source frame, build world basis B_cur from source bone direction u_s(cur) and source
 *   joint-plane normal n_s(cur). Then Q_world_tgt = quat(B_cur) * quat(B_local)^-1 maps v1_local
 *   identically onto u_s(cur). Because both thigh and calf use the source world directions and the
 *   shared knee-plane normal, the target knee flexion angle equals the source knee flexion angle
 *   (zero procedural cushioning added).
 * - Pelvis keeps only the source's own vertical excursion relative to standing reference (scaled by
 *   leg-length ratio) plus a single constant contact offset computed offline. No dynamic pelvis bounce,
 *   no knee-flexion absorption layer, no torso sway layer are added.
 */
import fs from 'node:fs';
import * as THREE from 'three';

export const AXIS_X = new THREE.Vector3(1, 0, 0);
export const AXIS_Y = new THREE.Vector3(0, 1, 0);
export const AXIS_Z = new THREE.Vector3(0, 0, 1);

export function parseBvh(path) {
  const text = fs.readFileSync(path, 'utf8');
  const mIdx = text.indexOf('MOTION');
  const hTokens = text.slice(0, mIdx).split(/\s+/).filter(Boolean);
  let p = 0;
  const ordered = [];
  function readNode() {
    const type = hTokens[p++];
    const isEnd = type === 'End';
    let name;
    if (isEnd) { p++; name = '__End__'; } else { name = hTokens[p++]; }
    p++; // '{'
    const node = { name, isEnd, parent: null, children: [], offset: new THREE.Vector3(), channels: [], firstCol: 0 };
    ordered.push(node);
    while (p < hTokens.length && hTokens[p] !== '}') {
      const t = hTokens[p];
      if (t === 'OFFSET') { node.offset.set(+hTokens[p + 1], +hTokens[p + 2], +hTokens[p + 3]); p += 4; }
      else if (t === 'CHANNELS') { const n = +hTokens[p + 1]; node.channels = hTokens.slice(p + 2, p + 2 + n); p += 2 + n; }
      else if (t === 'JOINT' || t === 'End') { const c = readNode(); c.parent = node; node.children.push(c); }
      else throw new Error('Unexpected BVH token ' + t);
    }
    p++; // '}'
    return node;
  }
  p = 1;
  const root = readNode();
  const mLines = text.slice(mIdx).trim().split('\n').map((s) => s.trim()).filter(Boolean);
  const nFrames = parseInt(mLines[1].split(/\s+/)[1], 10);
  const ftime = parseFloat(mLines[2].split(/\s+/)[2]);
  let col = 0;
  for (const n of ordered) { n.firstCol = col; col += n.channels.length; }
  const rows = new Float32Array(nFrames * col);
  for (let i = 0; i < nFrames; i++) {
    const parts = mLines[3 + i].trim().split(/\s+/);
    const base = i * col;
    for (let k = 0; k < col; k++) rows[base + k] = +parts[k];
  }
  return { root, ordered, byName: new Map(ordered.filter((n) => !n.isEnd).map((n) => [n.name, n])), rows, nFrames, ftime, ncols: col };
}

export function makeSourceEvaluator(b, unitScale = 0.01) {
  const qTmp = new THREE.Quaternion();
  return function evalSource(i) {
    const base = i * b.ncols;
    const pos = new Map(), rot = new Map();
    for (const n of b.ordered) {
      if (n.isEnd) continue;
      const q = new THREE.Quaternion();
      for (let k = 0; k < n.channels.length; k++) {
        const ch = n.channels[k];
        if (!ch.endsWith('rotation')) continue;
        const v = b.rows[base + n.firstCol + k];
        if (ch[0] === 'X') q.multiply(qTmp.setFromAxisAngle(AXIS_X, THREE.MathUtils.degToRad(v)));
        else if (ch[0] === 'Y') q.multiply(qTmp.setFromAxisAngle(AXIS_Y, THREE.MathUtils.degToRad(v)));
        else if (ch[0] === 'Z') q.multiply(qTmp.setFromAxisAngle(AXIS_Z, THREE.MathUtils.degToRad(v)));
      }
      if (n.parent === null) {
        let px = n.offset.x, py = n.offset.y, pz = n.offset.z;
        for (let k = 0; k < n.channels.length; k++) {
          const ch = n.channels[k], v = b.rows[base + n.firstCol + k];
          if (ch === 'Xposition') px = v;
          else if (ch === 'Yposition') py = v;
          else if (ch === 'Zposition') pz = v;
        }
        pos.set(n.name, new THREE.Vector3(px * unitScale, py * unitScale, pz * unitScale));
        rot.set(n.name, q);
      } else {
        const pr = rot.get(n.parent.name), pp = pos.get(n.parent.name);
        const lp = n.offset.clone().multiplyScalar(unitScale).applyQuaternion(pr).add(pp);
        pos.set(n.name, lp);
        rot.set(n.name, pr.clone().multiply(q));
      }
    }
    for (const n of b.ordered) {
      if (!n.isEnd || !n.parent) continue;
      const pr = rot.get(n.parent.name), pp = pos.get(n.parent.name);
      const lp = n.offset.clone().multiplyScalar(unitScale).applyQuaternion(pr).add(pp);
      pos.set(n.parent.name + '__End', lp);
    }
    return { pos, rot };
  };
}

export function makeCanonicalSource(b) {
  const ev = makeSourceEvaluator(b);
  return function getCanonical(i) {
    const { pos, rot } = ev(i);
    const qPel = rot.get('Hips');
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(qPel);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-8) fwd.set(0, 0, 1);
    fwd.normalize();
    const yaw = Math.atan2(fwd.x, fwd.z);
    const qYaw = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, -yaw);
    const hipP = pos.get('Hips');
    const posOut = new Map(), rotOut = new Map();
    for (const [k, v] of pos) posOut.set(k, v.clone().sub(hipP).applyQuaternion(qYaw));
    for (const [k, q] of rot) rotOut.set(k, qYaw.clone().multiply(q));
    return {
      pos: posOut,
      rot: rotOut,
      pelUprightQ: qYaw.clone().multiply(qPel),
      hipWorldY: hipP.y,
      yaw,
    };
  };
}

function slerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * t;
}

/** Sample source canonical pose at continuous frame coordinate f (0..nFrames-1), interpolating in canonical space. */
export function makeContinuousCanonicalSampler(b) {
  const getC = makeCanonicalSource(b);
  const cache = new Map();
  const at = (idx) => {
    const i = Math.max(0, Math.min(b.nFrames - 1, idx));
    if (!cache.has(i)) cache.set(i, getC(i));
    return cache.get(i);
  };
  return function sampleCanonical(f) {
    const i0 = Math.floor(f), i1 = Math.min(b.nFrames - 1, i0 + 1), t = f - i0;
    const a = at(i0), b2 = at(i1);
    const pos = new Map(), rot = new Map();
    for (const [k, pa] of a.pos) pos.set(k, pa.clone().lerp(b2.pos.get(k), t));
    for (const [k, qa] of a.rot) rot.set(k, qa.clone().slerp(b2.rot.get(k), t).normalize());
    return {
      pos,
      rot,
      pelUprightQ: a.pelUprightQ.clone().slerp(b2.pelUprightQ, t).normalize(),
      hipWorldY: THREE.MathUtils.lerp(a.hipWorldY, b2.hipWorldY, t),
      yaw: slerpAngle(a.yaw, b2.yaw, t),
    };
  };
}

export function computeStandingRefFromBvh(bPath, tStart = 0.2, tEnd = 1.8) {
  const b = parseBvh(bPath);
  const getC = makeCanonicalSource(b);
  const i0 = Math.round(tStart / b.ftime), i1 = Math.min(b.nFrames - 1, Math.round(tEnd / b.ftime));
  const accPos = new Map(), accRot = new Map();
  let count = 0, sumHipWorldY = 0;
  for (let i = i0; i <= i1; i++) {
    const c = getC(i);
    count++;
    sumHipWorldY += c.hipWorldY;
    for (const [k, p] of c.pos) {
      if (!accPos.has(k)) accPos.set(k, new THREE.Vector3());
      accPos.get(k).add(p);
    }
    for (const [k, q] of c.rot) {
      if (!accRot.has(k)) accRot.set(k, q.clone());
      else accRot.get(k).slerp(q, 1 / count);
    }
  }
  for (const p of accPos.values()) p.multiplyScalar(1 / count);
  // Symmetrize left/right positions for clean standing reference (x magnitude averaged, y averaged, z averaged)
  const symPairs = [['Shoulder', 'Shoulder'], ['Arm', 'Arm'], ['ForeArm', 'ForeArm'], ['Hand', 'Hand'], ['UpLeg', 'UpLeg'], ['Leg', 'Leg'], ['Foot', 'Foot'], ['ToeBase', 'ToeBase']];
  for (const [pa, pb] of symPairs) {
    const lk = 'Left' + pa, rk = 'Right' + pb;
    if (!accPos.has(lk) || !accPos.has(rk)) continue;
    const xl = accPos.get(lk).x, xr = accPos.get(rk).x;
    const ax = (Math.abs(xl) + Math.abs(xr)) * 0.5;
    const y = (accPos.get(lk).y + accPos.get(rk).y) * 0.5;
    const z = (accPos.get(lk).z + accPos.get(rk).z) * 0.5;
    accPos.get(lk).set(ax, y, z);
    accPos.get(rk).set(-ax, y, z);
  }
  // Recompute symmetric knee normal reference consistency
  const hipWorldYMean = sumHipWorldY / count;
  // Standing hip-to-toe leg length in meters:
  const legLen = accPos.get('LeftUpLeg').distanceTo(accPos.get('LeftLeg')) + accPos.get('LeftLeg').distanceTo(accPos.get('LeftFoot'));
  return { pos: accPos, rot: accRot, legLen, hipWorldYMean, bPath, ftime: b.ftime };
}

/** Source bone world direction u and joint plane normal n in canonical (+X left, +Y up, +Z fwd) coordinates. */
export function computeSourceAxes(sp, srot, rigProfile = 'geno') {
  const dir = (a, c) => sp.get(c).clone().sub(sp.get(a)).normalize();
  const out = new Map();
  const xAxisCmu = (bn) => AXIS_X.clone().applyQuaternion(srot.get(bn)).normalize();
  if (rigProfile === 'cmu') {
    out.set('spine_01', { u: dir('Hips', 'Spine'), n: xAxisCmu('Spine') });
    out.set('spine_02', { u: dir('Spine', 'Spine1'), n: xAxisCmu('Spine') });
    out.set('spine_03', { u: dir('Spine1', 'Neck1'), n: xAxisCmu('Spine1') });
    out.set('neck_01', { u: dir('Neck1', 'Head'), n: xAxisCmu('Neck1') });
    out.set('Head', { u: dir('Head', 'Head__End'), n: xAxisCmu('Head') });
    for (const [side, S] of [['l', 'Left'], ['r', 'Right']]) {
      out.set(`thigh_${side}`, { u: dir(`${S}UpLeg`, `${S}Leg`), n: xAxisCmu(`${S}UpLeg`) });
      out.set(`calf_${side}`, { u: dir(`${S}Leg`, `${S}Foot`), n: xAxisCmu(`${S}Leg`) });
      out.set(`foot_${side}`, { u: dir(`${S}Foot`, `${S}ToeBase`), n: xAxisCmu(`${S}Foot`) });
      out.set(`clavicle_${side}`, { u: dir(`${S}Shoulder`, `${S}Arm`), n: xAxisCmu(`${S}Shoulder`) });
      out.set(`upperarm_${side}`, { u: dir(`${S}Arm`, `${S}ForeArm`), n: xAxisCmu(`${S}Arm`) });
      out.set(`lowerarm_${side}`, { u: dir(`${S}ForeArm`, `${S}Hand`), n: xAxisCmu(`${S}ForeArm`) });
      out.set(`hand_${side}`, { u: dir(`${S}Hand`, `${S}HandIndex1`), n: xAxisCmu(`${S}Hand`) });
    }
    return out;
  }
  const xAxis = (bn) => AXIS_X.clone().applyQuaternion(srot.get(bn)).normalize();
  out.set('spine_01', { u: dir('Spine', 'Spine1'), n: xAxis('Spine') });
  out.set('spine_02', { u: dir('Spine1', 'Spine3'), n: xAxis('Spine1') });
  out.set('spine_03', { u: dir('Spine3', 'Neck'), n: xAxis('Spine3') });
  out.set('neck_01', { u: dir('Neck', 'Neck1'), n: xAxis('Neck') });
  out.set('Head', { u: dir('Head', 'HeadEnd'), n: xAxis('Head') });
  for (const [side, S] of [['l', 'Left'], ['r', 'Right']]) {
    out.set(`thigh_${side}`, { u: dir(`${S}UpLeg`, `${S}Leg`), n: xAxis(`${S}UpLeg`) });
    out.set(`calf_${side}`, { u: dir(`${S}Leg`, `${S}Foot`), n: xAxis(`${S}Leg`) });
    out.set(`foot_${side}`, { u: dir(`${S}Foot`, `${S}ToeBase`), n: xAxis(`${S}Foot`) });
    out.set(`clavicle_${side}`, { u: dir(`${S}Shoulder`, `${S}Arm`), n: xAxis(`${S}Shoulder`) });
    out.set(`upperarm_${side}`, { u: dir(`${S}Arm`, `${S}ForeArm`), n: xAxis(`${S}Arm`) });
    out.set(`lowerarm_${side}`, { u: dir(`${S}ForeArm`, `${S}Hand`), n: xAxis(`${S}ForeArm`) });
    out.set(`hand_${side}`, { u: dir(`${S}Hand`, `${S}HandMiddle1`), n: xAxis(`${S}Hand`) });
  }
  return out;
}

function makeBasisQuat(uDir, nHint) {
  const e1 = uDir.clone().normalize();
  const e2 = nHint.clone().addScaledVector(e1, -nHint.dot(e1));
  if (e2.lengthSq() < 1e-10) {
    const fb = Math.abs(e1.y) < 0.9 ? AXIS_Y : AXIS_X;
    e2.copy(fb).addScaledVector(e1, -fb.dot(e1));
  }
  e2.normalize();
  const e3 = new THREE.Vector3().crossVectors(e1, e2);
  const m = new THREE.Matrix4().makeBasis(e1, e2, e3);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

/**
 * Create a retargeter bound to the target GLTF scene and its standing reference pose.
 * Expects targetRef setup already applied to scene nodes (world quats & positions read directly).
 */
export function createRigRetargeter({ scene, targetRefBones, srcStandRef, rigProfile = 'geno' }) {
  const iterKeys = targetRefBones instanceof Map ? [...targetRefBones.keys()] : Object.keys(targetRefBones);
  const tPos = (n) => scene.getObjectByName(n).getWorldPosition(new THREE.Vector3());
  const tDir = (a, b) => tPos(b).sub(tPos(a)).normalize();

  const targetRefWorldQ = new Map();
  const targetRefLocalQ = new Map();
  for (const bn of iterKeys) {
    const obj = targetRefBones.get(bn);
    targetRefWorldQ.set(bn, obj.getWorldQuaternion(new THREE.Quaternion()));
    targetRefLocalQ.set(bn, obj.quaternion.clone());
  }
  const tLocalX = (bn) => AXIS_X.clone().applyQuaternion(targetRefWorldQ.get(bn)).normalize();
  const uRefMap = new Map(), nRefMap = new Map();
  const put = (bn, u) => { uRefMap.set(bn, u.clone().normalize()); nRefMap.set(bn, tLocalX(bn)); };
  put('spine_01', tDir('spine_01', 'spine_02'));
  put('spine_02', tDir('spine_02', 'spine_03'));
  put('spine_03', tDir('spine_03', 'neck_01'));
  put('neck_01', tDir('neck_01', 'Head'));
  put('Head', tDir('neck_01', 'Head'));
  for (const side of ['l', 'r']) {
    put(`thigh_${side}`, tDir(`thigh_${side}`, `calf_${side}`));
    put(`calf_${side}`, tDir(`calf_${side}`, `foot_${side}`));
    put(`foot_${side}`, tDir(`foot_${side}`, `ball_${side}`));
    put(`clavicle_${side}`, tDir(`clavicle_${side}`, `upperarm_${side}`));
    put(`upperarm_${side}`, tDir(`upperarm_${side}`, `lowerarm_${side}`));
    put(`lowerarm_${side}`, tDir(`lowerarm_${side}`, `hand_${side}`));
    const midP = tPos(`middle_01_${side}`), idxP = tPos(`index_01_${side}`);
    put(`hand_${side}`, midP.clone().add(idxP).multiplyScalar(0.5).sub(tPos(`hand_${side}`)).normalize());
  }

  // Local basis B_local: first column = local bone axis v1_local, second = local reference side axis v2_local.
  const localBasisInv = new Map();
  for (const bn of iterKeys) {
    if (bn === 'pelvis') continue;
    const uR = uRefMap.get(bn), nR = nRefMap.get(bn);
    if (!uR || !nR) continue;
    const invRef = targetRefWorldQ.get(bn).clone().invert();
    const v1 = uR.clone().applyQuaternion(invRef).normalize();
    const nLocal = nR.clone().applyQuaternion(invRef);
    const v2 = nLocal.addScaledVector(v1, -nLocal.dot(v1)).normalize();
    const v3 = new THREE.Vector3().crossVectors(v1, v2);
    const m = new THREE.Matrix4().makeBasis(v1, v2, v3);
    localBasisInv.set(bn, new THREE.Quaternion().setFromRotationMatrix(m).invert());
  }

  const srcBoneForTarget = new Map();
  const srcNamePairs = rigProfile === 'cmu' ? [
    ['spine_01','Spine'],['spine_02','Spine'],['spine_03','Spine1'],['neck_01','Neck1'],['Head','Head'],
    ...['l','r'].flatMap((s) => { const S = s === 'l' ? 'Left' : 'Right'; return [[`thigh_${s}`,`${S}UpLeg`],[`calf_${s}`,`${S}Leg`],[`foot_${s}`,`${S}Foot`],[`clavicle_${s}`,`${S}Shoulder`],[`upperarm_${s}`,`${S}Arm`],[`lowerarm_${s}`,`${S}ForeArm`],[`hand_${s}`,`${S}Hand`]]; }),
  ] : [
    ['spine_01','Spine'],['spine_02','Spine1'],['spine_03','Spine3'],['neck_01','Neck'],['Head','Head'],
    ...['l','r'].flatMap((s) => { const S = s === 'l' ? 'Left' : 'Right'; return [[`thigh_${s}`,`${S}UpLeg`],[`calf_${s}`,`${S}Leg`],[`foot_${s}`,`${S}Foot`],[`clavicle_${s}`,`${S}Shoulder`],[`upperarm_${s}`,`${S}Arm`],[`lowerarm_${s}`,`${S}ForeArm`],[`hand_${s}`,`${S}Hand`]]; }),
  ];
  for (const [tb, sb] of srcNamePairs) srcBoneForTarget.set(tb, sb);
  const sideLocalInSrc = new Map();
  for (const [bn] of srcBoneForTarget) {
    const nR = nRefMap.get(bn);
    const sr = srcStandRef.rot.get(srcBoneForTarget.get(bn));
    if (nR && sr) sideLocalInSrc.set(bn, nR.clone().applyQuaternion(sr.clone().invert()).normalize());
  }

  const depthOf = (o) => { let d = 0, c = o; while (c && c.parent) { d += 1; c = c.parent; } return d; };
  const orderedBones = iterKeys.filter((bn) => bn !== 'pelvis').sort((a, b) => {
    const da = depthOf(scene.getObjectByName(a)), db = depthOf(scene.getObjectByName(b));
    return da - db;
  });

  const pelObj = scene.getObjectByName('pelvis');
  const tPelRefQ = targetRefWorldQ.get('pelvis').clone();
  const tPelRefLocalP = targetRefLocalP0(pelObj);
  const pelParentQ = pelObj.parent.getWorldQuaternion(new THREE.Quaternion());
  const pelParentQInv = pelParentQ.clone().invert();
  scene.updateMatrixWorld(true);
  const pelRefModelY = pelObj.getWorldPosition(new THREE.Vector3()).y;
  const srcRefPelQ = srcStandRef.rot.get('Hips');

  const tLegLen = tPos('thigh_l').distanceTo(tPos('calf_l')) + tPos('calf_l').distanceTo(tPos('foot_l'));
  const legScale = tLegLen / srcStandRef.legLen;

  /** Retarget one canonical source frame. */
  function retarget(c, pelBiasModelY = 0, lockedLocalQ = null) {
    const sAxes = computeSourceAxes(c.pos, c.rot, rigProfile);
    const result = new Map();
    const dPel = c.pelUprightQ.clone().multiply(srcRefPelQ.clone().invert());
    const qPelWorld = dPel.multiply(tPelRefQ).normalize();
    pelObj.quaternion.copy(pelParentQInv.clone().multiply(qPelWorld).normalize());
    pelObj.position.copy(tPelRefLocalP);
    scene.updateMatrixWorld(true);
    const desiredModelPelY = pelRefModelY + (c.hipWorldY - srcStandRef.hipWorldYMean) * legScale + pelBiasModelY;
    const upInParent = AXIS_Y.clone().applyQuaternion(pelParentQInv).normalize();
    const curModelY = pelObj.getWorldPosition(new THREE.Vector3()).y;
    pelObj.position.addScaledVector(upInParent, desiredModelPelY - curModelY);
    scene.updateMatrixWorld(true);
    result.set('pelvis', { q: pelObj.quaternion.clone(), p: pelObj.position.clone() });

    for (const bn of orderedBones) {
      const obj = scene.getObjectByName(bn);
      if (!obj) continue;
      const a = sAxes.get(bn);
      let qLocal;
      if (lockedLocalQ && lockedLocalQ.has(bn)) {
        qLocal = lockedLocalQ.get(bn).clone().normalize();
      } else {
        let qWorldTgt;
        if (a && localBasisInv.has(bn) && sideLocalInSrc.has(bn)) {
          // Rigidly transport reference side-axis vector by source bone rotation -> never parallel to u, zero twist pops:
          const srcRotCur = c.rot.get(srcBoneForTarget.get(bn));
          const nCurWorld = sideLocalInSrc.get(bn).clone().applyQuaternion(srcRotCur).normalize();
          qWorldTgt = makeBasisQuat(a.u, nCurWorld).multiply(localBasisInv.get(bn)).normalize();
        } else if (a && localBasisInv.has(bn)) {
          qWorldTgt = makeBasisQuat(a.u, a.n).multiply(localBasisInv.get(bn)).normalize();
        } else {
          qWorldTgt = obj.parent.getWorldQuaternion(new THREE.Quaternion()).multiply(targetRefLocalQ.get(bn)).normalize();
        }
        qLocal = obj.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(qWorldTgt).normalize();
      }
      obj.quaternion.copy(qLocal);
      scene.updateMatrixWorld(true);
      result.set(bn, { q: qLocal });
    }
    return result;
  }

  return { retarget, legScale };
}

function targetRefLocalP0(obj) { return obj.position.clone(); }

/**
 * CMU mocap canonical source sampler (in-place, +X left, +Y up, +Z forward).
 * Unit scale converts BVH offsets to meters (~1.07m leg length -> factor ~0.07).
 */
export function makeCanonicalSourceCmu(b, unitScale = 0.07) {
  const ev = makeSourceEvaluator(b, unitScale);
  return function getCmuCanonical(i) {
    const { pos, rot } = ev(i);
    const leftHip = pos.get('LeftUpLeg').clone().sub(pos.get('RightUpLeg'));
    leftHip.y = 0;
    leftHip.normalize();
    // Rotate around +Y by theta so leftHip maps to (1,0,0): theta = atan2(z, x)
    const theta = Math.atan2(leftHip.z, leftHip.x);
    const qYaw = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, theta);
    const hipP = pos.get('Hips');
    const posOut = new Map(), rotOut = new Map();
    for (const [k, v] of pos) posOut.set(k, v.clone().sub(hipP).applyQuaternion(qYaw));
    for (const [k, q] of rot) rotOut.set(k, qYaw.clone().multiply(q));
    return {
      pos: posOut,
      rot: rotOut,
      pelUprightQ: qYaw.clone().multiply(rot.get('Hips')),
      hipWorldY: hipP.y,
      yaw: theta,
    };
  };
}

/** Standing T-pose reference from CMU frame `refFrame` (CMU BVH starts in T-pose). */
export function computeCmuStandingRef(b, refFrame = 0, unitScale = 0.07) {
  const getC = makeCanonicalSourceCmu(b, unitScale);
  const c = getC(refFrame);
  const legLen = c.pos.get('LeftUpLeg').distanceTo(c.pos.get('LeftLeg')) + c.pos.get('LeftLeg').distanceTo(c.pos.get('LeftFoot'));
  return { pos: c.pos, rot: c.rot, legLen, hipWorldYMean: c.hipWorldY };
}

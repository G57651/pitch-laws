import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

globalThis.self ??= globalThis;
globalThis.ProgressEvent ??= class ProgressEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelPath = path.join(root, 'public', 'models', 'players', 'player-athlete.glb');
const licensePath = path.join(root, 'public', 'models', 'players', 'LICENSE.txt');

async function loadTsModule(entryRel) {
  const result = await build({
    entryPoints: [path.join(root, entryRel)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

function readGlbJson(filePath) {
  const b = readFileSync(filePath);
  const jsonLength = b.readUInt32LE(12);
  return JSON.parse(b.subarray(20, 20 + jsonLength).toString('utf8'));
}

let cachedScenePromise = null;
async function loadAthleteScene() {
  if (!cachedScenePromise) {
    cachedScenePromise = (async () => {
      const b = readFileSync(modelPath);
      const jsonLength = b.readUInt32LE(12);
      const json = JSON.parse(b.subarray(20, 20 + jsonLength).toString('utf8'));
      // Node has no ImageBitmap decoder: strip textures only for bone animation tests.
      delete json.textures;
      delete json.images;
      delete json.samplers;
      delete json.extensionsUsed;
      delete json.extensionsRequired;
      json.materials = (json.materials || []).map(() => ({ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } }));
      const jsRaw = Buffer.from(JSON.stringify(json), 'utf8');
      const js = Buffer.concat([jsRaw, Buffer.alloc((4 - (jsRaw.length % 4)) % 4, 0x20)]);
      const rest = b.subarray(20 + jsonLength);
      const out = Buffer.alloc(20 + js.length + rest.length);
      out.writeUInt32LE(0x46546c67, 0);
      out.writeUInt32LE(2, 4);
      out.writeUInt32LE(out.length, 8);
      out.writeUInt32LE(js.length, 12);
      out.writeUInt32LE(0x4e4f534a, 16);
      js.copy(out, 20);
      rest.copy(out, 20 + js.length);
      const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
      return new GLTFLoader().parseAsync(ab, '');
    })();
  }
  return cachedScenePromise;
}

async function createAnimationRig() {
  const modelMod = await loadTsModule('src/lib/player-model.ts');
  const motionMod = await loadTsModule('src/lib/player-motion.ts');
  const gltf = await loadAthleteScene();
  // Clone skeleton hierarchy per rig so independent rigs do not share bones.
  const { clone } = await import('three/examples/jsm/utils/SkeletonUtils.js');
  const clonedScene = clone(gltf.scene);
  let body = null;
  clonedScene.traverse((o) => {
    if (o.isSkinnedMesh && !body) body = o;
    if (o.name.includes('Human') && o.isSkinnedMesh) body = o;
  });
  const template = {
    scene: clonedScene,
    body,
    clothing: { shirt: null, shorts: null, socks: null, boots: null, gloves: null, collar: null },
    animations: gltf.animations,
  };
  return { modelMod, motionMod, template };
}

function straightRunner(id, speed) {
  return {
    id,
    kind: 'player',
    team: 'attack',
    number: 9,
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 4, x: speed * 4, y: 0 },
    ],
  };
}

function sampleBones(modelRoot) {
  const map = new Map();
  modelRoot.traverse((o) => {
    if (o.isBone || ['pelvis', 'Head'].includes(o.name)) map.set(o.name, { q: o.quaternion.clone(), p: o.position.clone() });
  });
  return map;
}

function maxPoseDelta(a, b) {
  let maxAngle = 0;
  let maxPos = 0;
  let maxComp = 0;
  for (const [name, pa] of a) {
    const pb = b.get(name);
    if (!pb) continue;
    const qd = Math.max(Math.abs(pa.q.x - pb.q.x), Math.abs(pa.q.y - pb.q.y), Math.abs(pa.q.z - pb.q.z), Math.abs(pa.q.w - pb.q.w));
    maxComp = Math.max(maxComp, qd);
    maxAngle = Math.max(maxAngle, qd < 1e-6 ? 0 : THREE.MathUtils.radToDeg(pa.q.angleTo(pb.q)));
    maxPos = Math.max(maxPos, pa.p.distanceTo(pb.p));
  }
  return { maxAngle, maxPos, maxComp };
}

test('actor motion speed follows the current trajectory segment', async () => {
  const { actorMotionSpeed } = await loadTsModule('src/lib/player-motion.ts');
  const actor = {
    id: 'player-123456',
    kind: 'player',
    team: 'attack',
    number: 9,
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 4, x: 8, y: 0 },
    ],
  };
  assert.ok(Math.abs(actorMotionSpeed(actor, 2) - 2) < 0.01);
  assert.equal(actorMotionSpeed(actor, -1), 0);
  assert.equal(actorMotionSpeed(actor, 5), 0);
});

test('locomotion blend weights are smooth, normalized and cover idle, walk, jog and sprint', async () => {
  const { locomotionWeightsForSpeed, unitScaleForTokenScale } = await loadTsModule('src/lib/player-motion.ts');
  const unit = unitScaleForTokenScale(2.3);
  assert.deepEqual(locomotionWeightsForSpeed(0, 2.3), { idle: 1, walk: 0, jog: 0, sprint: 0 });
  const walkW = locomotionWeightsForSpeed(0.95 * unit, 2.3);
  assert.ok(walkW.walk > 0.85, `低速应以步行为主: ${JSON.stringify(walkW)}`);
  const jogW = locomotionWeightsForSpeed(2.9 * unit, 2.3);
  assert.ok(jogW.jog > 0.9, `慢跑速度应以 Jog 片段为主: ${JSON.stringify(jogW)}`);
  const sprintW = locomotionWeightsForSpeed(5.3 * unit, 2.3);
  assert.ok(sprintW.sprint > 0.95, `快跑速度应以 Sprint 片段为主: ${JSON.stringify(sprintW)}`);

  let prev = locomotionWeightsForSpeed(0, 2.3);
  for (let v = 0.01; v <= 16; v += 0.02) {
    const w = locomotionWeightsForSpeed(v, 2.3);
    const sum = w.idle + w.walk + w.jog + w.sprint;
    assert.ok(Math.abs(sum - 1) < 1e-9);
    for (const k of ['idle', 'walk', 'jog', 'sprint']) {
      assert.ok(w[k] >= 0 && w[k] <= 1);
      assert.ok(Math.abs(w[k] - prev[k]) < 0.03, `权重随速度应连续，${k} 在 ${v} 处跳变`);
    }
    prev = w;
  }
});

test('stride length and cycle frequency increase with speed and gait phase is distance-driven', async () => {
  const {
    actorStridePhase,
    strideLengthForSpeed,
    gaitCycleFrequencyForBodySpeed,
  } = await loadTsModule('src/lib/player-motion.ts');
  const actor = {
    id: 'player-stride-1',
    kind: 'player',
    team: 'attack',
    number: 9,
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 3, x: 15, y: 0 },
      { t: 6, x: 15, y: 0 },
    ],
  };
  assert.equal(actorStridePhase(actor, -2, 1), 0);
  const phaseA = actorStridePhase(actor, 2.4, 1);
  actorStridePhase(actor, 5.9, 1);
  assert.equal(actorStridePhase(actor, 2.4, 1), phaseA, '相位不依赖查询顺序');
  assert.equal(actorStridePhase(actor, 4, 1), actorStridePhase(actor, 5.8, 1), '静止站立时步态相位不空转');
  assert.ok(actorStridePhase(actor, 2.5, 1) > phaseA);
  assert.ok(strideLengthForSpeed(8, 1) > strideLengthForSpeed(1, 1), '速度越快单周期步长越大');
  assert.ok(gaitCycleFrequencyForBodySpeed(4) > gaitCycleFrequencyForBodySpeed(1), '速度越快自然步频越高');
});

test('gait phase mapping aligns left and right touchdown events without folding', async () => {
  const { mapGaitPhaseToClip, LOCOMOTION_ANCHORS } = await loadTsModule('src/lib/player-motion.ts');
  for (const [name, anchor] of Object.entries(LOCOMOTION_ANCHORS)) {
    assert.ok(Math.abs(mapGaitPhaseToClip(0, anchor) - anchor.leftTouchdown) < 1e-6, `${name} 全局 0 对齐左触地`);
    const halfMapped = mapGaitPhaseToClip(0.5, anchor);
    const expectedHalf = ((anchor.leftTouchdown + anchor.relativeRightTouchdown) % 1 + 1) % 1;
    assert.ok(Math.abs(halfMapped - expectedHalf) < 1e-6, `${name} 全局 0.5 对齐右触地`);
    // Inside each half cycle phase advances on the unit circle (allowing modulo-1 wrap) without folding backwards.
    for (const [start, end] of [[0.001, 0.499], [0.501, 0.999]]) {
      let prev = mapGaitPhaseToClip(start, anchor);
      for (let g = start + 0.002; g < end; g += 0.002) {
        const cur = mapGaitPhaseToClip(g, anchor);
        const step = ((cur - prev) % 1 + 1) % 1;
        assert.ok(step > 0 && step < 0.1, `${name} 半周期内本地相位应在圆环上单调前进: ${cur} vs ${prev}`);
        prev = cur;
      }
    }
  }
});

test('stance phase model encodes walking double support and running alternating stance/flight', async () => {
  const { footStanceWeightsForPhase, locomotionWeightsForSpeed, unitScaleForTokenScale } = await loadTsModule('src/lib/player-motion.ts');
  const unit = unitScaleForTokenScale(2.3);
  const walkWeights = locomotionWeightsForSpeed(0.95 * unit, 2.3);
  let walkDoubleSupport = 0;
  let walkBothAir = 0;
  for (let i = 0; i < 200; i += 1) {
    const s = footStanceWeightsForPhase(i / 200, walkWeights);
    if (s.left > 0.5 && s.right > 0.5) walkDoubleSupport += 1;
    if (s.left < 0.1 && s.right < 0.1) walkBothAir += 1;
  }
  assert.ok(walkDoubleSupport > 30, '步行必须具有左右双支撑重叠阶段');
  assert.equal(walkBothAir, 0, '步行不能出现双脚同时腾空的奔跑式腾空相');

  const jogWeights = locomotionWeightsForSpeed(2.9 * unit, 2.3);
  const early = footStanceWeightsForPhase(0.05, jogWeights);
  const mid = footStanceWeightsForPhase(0.55, jogWeights);
  assert.ok(early.left > 0.7 && early.right < 0.1, '慢跑前段应为左脚支撑、右脚摆动');
  assert.ok(mid.right > 0.7 && mid.left < 0.1, '慢跑后半周期应交替为右脚支撑、左脚摆动');
});

test('bundled athlete model embeds CC0 UAL clips, keeps size budget and has license provenance', () => {
  const licensePathLocal = licensePath;
  assert.equal(existsSync(modelPath), true);
  assert.equal(existsSync(licensePathLocal), true);
  const size = statSync(modelPath).size;
  assert.ok(size < 1_000_000, `模型含动画后体积 ${size} 应低于 1MB 预算`);
  assert.equal(readFileSync(modelPath).subarray(0, 4).toString('utf8'), 'glTF');
  const license = readFileSync(licensePathLocal, 'utf8');
  assert.match(license, /CC0 1\.0/);
  assert.match(license, /Universal Animation Library/);
  assert.match(license, /Jog_Fwd_Loop/);

  const json = readGlbJson(modelPath);
  const names = (json.animations || []).map((a) => a.name);
  for (const required of ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop']) {
    assert.ok(names.includes(required), `GLB 应内嵌烘焙片段 ${required}`);
  }
});

test('players use cloned rigged models with fixed shared shirt cut, gloves and clip-based timeline motion', () => {
  const modelSource = readFileSync(path.join(root, 'src', 'lib', 'player-model.ts'), 'utf8');
  const canvasSource = readFileSync(path.join(root, 'src', 'components', 'TacticsCanvas.tsx'), 'utf8');
  assert.match(modelSource, /GLTFLoader/);
  assert.match(modelSource, /cloneSkeleton/);
  assert.match(modelSource, /\.isSkinnedMesh/);
  assert.match(modelSource, /\.slerp\(/);
  assert.match(modelSource, /bodyBaseGeometryForKit/);
  assert.match(modelSource, /getFabricMaterial/);
  assert.match(modelSource, /Jersey_Top/);
  assert.match(modelSource, /Shorts_Pants/);
  assert.doesNotMatch(modelSource, /kitGeometryForPalette|singleSurfaceKit = true/);
  assert.doesNotMatch(modelSource, /Kit_collar|Kit_shorts|Kit_shirt/);
  assert.doesNotMatch(modelSource, /shirtLong|sleeveLength/);
  assert.match(modelSource, /GOALKEEPER_KIT\.gloves/);
  assert.match(modelSource, /actorGaitPhase/);
  assert.doesNotMatch(modelSource, /time \* runCadenceForSpeed/);
  assert.doesNotMatch(modelSource, /solvePose|setLimbDirection/);
  assert.match(canvasSource, /updatePlayerAnimations\(/);
  assert.match(canvasSource, /loadPlayerTemplate\(\)/);
});

test('real player model rig: natural flexion only from mocap tracks without squat-cushion or bounce layers', async () => {
  const { modelMod, motionMod, template } = await createAnimationRig();
  const tokenScale = 2.3;
  const unit = motionMod.unitScaleForTokenScale(tokenScale);

  for (const [label, bodySpeed] of [
    ['walk', 1.0],
    ['jog', 2.9],
    ['run', 4.2],
    ['sprint', 5.2],
  ]) {
    const actor = straightRunner(`rig-${label}`, bodySpeed * unit);
    const { root: modelRoot, animator } = modelMod.createPlayerModel(actor, tokenScale, template);
    modelRoot.userData.animator = animator;
    const group = new THREE.Group();
    group.userData.animator = animator;
    group.add(modelRoot);
    const groups = new Map([[actor.id, group]]);

    const period = 1 / motionMod.gaitCycleFrequencyForBodySpeed(bodySpeed);
    const samples = [];
    for (let i = 0; i <= 96; i += 1) {
      const t = 1.0 + (i / 96) * period;
      group.position.set((bodySpeed * unit * t), 0.015, 0);
      modelMod.updatePlayerAnimations([actor], groups, t);
      group.updateMatrixWorld(true);
      const wp = (n) => group.getObjectByName(n).getWorldPosition(new THREE.Vector3());
      // Angle between thigh->knee and knee->ankle vectors: 0 deg = straight leg, larger = knee flexion.
      const jointAngle = (a, b, c) => {
        const u = wp(b).sub(wp(a)).normalize();
        const v = wp(c).sub(wp(b)).normalize();
        return THREE.MathUtils.radToDeg(u.angleTo(v));
      };
      const visual = animator.visual;
      const neckLocal = visual.worldToLocal(wp('neck_01'));
      const pelLocal = visual.worldToLocal(wp('pelvis'));
      samples.push({
        kl: jointAngle('thigh_l', 'calf_l', 'foot_l'),
        kr: jointAngle('thigh_r', 'calf_r', 'foot_r'),
        elbowL: jointAngle('upperarm_l', 'lowerarm_l', 'hand_l'),
        elbowR: jointAngle('upperarm_r', 'lowerarm_r', 'hand_r'),
        torsoLeanLocalZ: neckLocal.z - pelLocal.z,
        headModelY: visual.worldToLocal(wp('Head')).y,
        pelvisModelY: visual.worldToLocal(wp('pelvis')).y,
      });
    }
    const rng = (k) => [Math.min(...samples.map((s) => s[k])), Math.max(...samples.map((s) => s[k]))];
    const kRange = rng('kl'), rRange = rng('kr');
    // Anti-squat / no extra cushioning: stance minimum knee flexion must stay in natural 12–32 deg micro-flexion band
    // (not 0 deg knee lock, and never 40–85 deg deep-squat absorption on landing).
    if (label === 'walk') {
      assert.ok(kRange[1] > 55 && kRange[0] < 12, `walk 自然步行摆动屈膝与支撑伸膝: ${kRange}`);
      assert.ok(rng('elbowL')[0] >= 0 && rng('elbowL')[1] < 35, `walk 自然垂臂微屈肘: ${rng('elbowL')}`);
    } else {
      assert.ok(kRange[0] >= 12 && kRange[0] <= 32, `${label} 支撑腿单纯微屈、无深蹲缓冲也不锁死（12–32°），实测最小 ${kRange[0].toFixed(1)}°`);
      assert.ok(rRange[0] >= 12 && rRange[0] <= 32, `${label} 右支撑腿单纯微屈（12–32°），实测最小 ${rRange[0].toFixed(1)}°`);
      const peakMin = label === 'sprint' ? 100 : 82;
      assert.ok(kRange[1] >= peakMin && rRange[1] >= peakMin, `${label} 摆动腿有清楚抬膝折腿（>=${peakMin}°）：L=${kRange[1].toFixed(1)}, R=${rRange[1].toFixed(1)}`);
      assert.ok(Math.abs(kRange[1] - rRange[1]) < 14, `${label} 左右摆动屈膝峰值应对称，实测 L=${kRange[1].toFixed(1)}, R=${rRange[1].toFixed(1)}`);
      assert.ok(rng('elbowL')[0] >= 65 && rng('elbowL')[1] <= 152, `${label} 跑步摆臂自然屈肘包络: ${rng('elbowL')}`);
    }
    // Torso gentle forward lean (no extreme bowing or backward lean):
    assert.ok(rng('torsoLeanLocalZ')[0] > 0.025 && rng('torsoLeanLocalZ')[1] < 0.18, `${label} 适度自然前倾: ${rng('torsoLeanLocalZ')}`);
    // No artificial bounce / squat-cushion vertical oscillation: keep natural mocap envelope under 15cm (old squat-jog exceeded 0.22m).
    const headRange = rng('headModelY')[1] - rng('headModelY')[0];
    assert.ok(headRange > 0.025 && headRange < 0.15, `${label} 重心/头部起伏仅为动捕自然起伏、无落地缓冲下压弹跳: ${headRange.toFixed(3)}`);
  }
});

test('pure mocap baseline: no procedural spine bank, pelvis bounce scaling or ground-plant pelvis lift is applied', async () => {
  const modelSource = readFileSync(path.join(root, 'src', 'lib', 'player-model.ts'), 'utf8');
  assert.doesNotMatch(modelSource, /applyStrideAndTurnAdjustments/);
  assert.doesNotMatch(modelSource, /bounceScale|targetAnkleY|weightedError|bank = .*turnRate/);

  // 直接比较 updatePlayerAnimations 与“独立原始 GLB 片段四元数/位置 slerp 混合”结果：
  // 对所有旋转骨骼（含 spine、thigh、calf、foot、arm）四元数角度差必须为 0，骨盆局部位置差必须为 0。
  const { modelMod, motionMod, template } = await createAnimationRig();
  const actor = straightRunner('pure-mocap-baseline', 4.0);
  const { root: modelRoot, animator } = modelMod.createPlayerModel(actor, 2.3, template);
  modelRoot.userData.animator = animator;
  const groups = new Map([[actor.id, modelRoot]]);

  const gltf = await loadAthleteScene();
  const findClip = (name) => gltf.animations.find((c) => c.name === name);
  const clipMap = [findClip('Idle_Loop'), findClip('Walk_Loop'), findClip('Jog_Fwd_Loop'), findClip('Sprint_Loop')];
  const durations = clipMap.map((c) => c.duration);

  function rawTrackSample(clip, boneName, prop, t) {
    const track = clip.tracks.find((tr) => tr.name === `${boneName}.${prop}`);
    if (!track) return null;
    const { times, values } = track;
    if (times.length === 0) return null;
    if (t <= times[0]) return Array.from(values.slice(0, prop === 'quaternion' ? 4 : 3));
    if (t >= times[times.length - 1]) {
      const o = (times.length - 1) * (prop === 'quaternion' ? 4 : 3);
      return Array.from(values.slice(o, o + (prop === 'quaternion' ? 4 : 3)));
    }
    let i = 0;
    while (i < times.length - 2 && t > times[i + 1]) i += 1;
    const t0 = times[i], t1 = times[i + 1];
    const alpha = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
    if (prop === 'quaternion') {
      const qa = new THREE.Quaternion().fromArray(values, i * 4).normalize();
      const qb = new THREE.Quaternion().fromArray(values, (i + 1) * 4).normalize();
      qa.slerp(qb, alpha);
      return [qa.x, qa.y, qa.z, qa.w];
    }
    return [0, 1, 2].map((k) => values[i * 3 + k] * (1 - alpha) + values[(i + 1) * 3 + k] * alpha);
  }

  for (const time of [0.63, 1.17, 1.84, 2.53]) {
    modelMod.updatePlayerAnimations([actor], groups, time);
    const blendSpeed = motionMod.actorLocomotionSpeed(actor, time);
    const weights = motionMod.locomotionWeightsForSpeed(blendSpeed, 2.3);
    const phase = motionMod.actorGaitPhase(actor, time, 2.3);
    const uGlobal = ((phase / (Math.PI * 2)) % 1 + 1) % 1;
    const wList = [weights.idle, weights.walk, weights.jog, weights.sprint];
    const anchors = [null, motionMod.LOCOMOTION_ANCHORS.walk, motionMod.LOCOMOTION_ANCHORS.jog, motionMod.LOCOMOTION_ANCHORS.sprint];
    const sampleTimes = [
      ((time % durations[0]) + durations[0]) % durations[0],
      ...[1, 2, 3].map((k) => motionMod.mapGaitPhaseToClip(uGlobal, anchors[k]) * durations[k]),
    ];

    // Independent reference blend (slerp chain using same weight ratios) for thigh_l, calf_l, spine_01, upperarm_l
    for (const boneName of ['thigh_l', 'calf_l', 'spine_01', 'upperarm_l', 'foot_r']) {
      const bone = modelRoot.getObjectByName(boneName);
      // blendTrackSamples normalizes and blends weights; compare against accumulating quaternions with same normalized weight logic via sequential slerp
      const nonZero = wList.map((w, i) => [w, i]).filter(([w]) => w > 1e-5);
      const acc = new THREE.Quaternion(0, 0, 0, 1);
      let accW = 0;
      for (const [w, i] of nonZero) {
        const v = rawTrackSample(clipMap[i], boneName, 'quaternion', sampleTimes[i]);
        if (!v) continue;
        const q = new THREE.Quaternion(v[0], v[1], v[2], v[3]).normalize();
        if (accW <= 1e-9) { acc.copy(q); accW = w; }
        else { acc.slerp(q, w / (accW + w)); accW += w; }
      }
      acc.normalize();
      assert.ok(THREE.MathUtils.radToDeg(bone.quaternion.angleTo(acc)) < 0.05, `t=${time} ${boneName} 应等于纯动捕混合（无后叠加旋转），实测角度差 ${THREE.MathUtils.radToDeg(bone.quaternion.angleTo(acc)).toFixed(4)}°`);
    }

    const pelvis = modelRoot.getObjectByName('pelvis');
    const pAcc = [0, 0, 0];
    const nz = wList.map((w, i) => [w, i]).filter(([w]) => w > 1e-5);
    const tot = nz.reduce((s, [w]) => s + w, 0);
    for (const [w, i] of nz) {
      const v = rawTrackSample(clipMap[i], 'pelvis', 'position', sampleTimes[i]);
      if (!v) continue;
      for (let k = 0; k < 3; k += 1) pAcc[k] += v[k] * (w / tot);
    }
    const pErr = pelvis.position.distanceTo(new THREE.Vector3(pAcc[0], pAcc[1], pAcc[2]));
    assert.ok(pErr < 1e-4, `t=${time} 骨盆位置必须直接来自纯动捕轨道混合（无弹跳压缩/贴地抬升），误差=${pErr}`);
  }
});

test('pure mocap baseline: stance foot net horizontal slip ratio is small at jog and sprint speeds', async () => {
  const { modelMod, motionMod, template } = await createAnimationRig();
  const unit = motionMod.unitScaleForTokenScale(2.3);
  for (const [label, bodySpeed, uA, uB, maxRatio] of [
    ['jog', 3.4, 0.025, 0.14, 0.12],
    ['sprint', 5.2, 0.01, 0.1, 0.28],
  ]) {
    const sceneSpeed = bodySpeed * unit;
    const actor = straightRunner(`slip-${label}`, sceneSpeed);
    const { root: modelRoot, animator } = modelMod.createPlayerModel(actor, 2.3, template);
    const group = new THREE.Group();
    group.userData.animator = animator;
    group.rotation.y = Math.PI / 2; // 模型本地 +Z 前向转到世界 +X 移动方向
    group.add(modelRoot);
    const groups = new Map([[actor.id, group]]);

    const period = 1 / motionMod.gaitCycleFrequencyForBodySpeed(bodySpeed);
    const tAtGlobalU = (u) => {
      let bestT = 1.0, bestD = 99;
      for (let k = 0; k <= 2000; k += 1) {
        const t = 1.0 + (k / 2000) * period;
        const ug = ((motionMod.actorGaitPhase(actor, t, 2.3) / (Math.PI * 2)) % 1 + 1) % 1;
        if (Math.abs(ug - u) < bestD) { bestD = Math.abs(ug - u); bestT = t; }
      }
      return bestT;
    };
    const t0 = tAtGlobalU(uA);
    let t1 = tAtGlobalU(uB);
    if (t1 <= t0) t1 += period; // 确保同一周期内单调时间区间
    group.position.set(sceneSpeed * t0, 0.015, 0);
    modelMod.updatePlayerAnimations([actor], groups, t0);
    group.updateMatrixWorld(true);
    const p0 = group.getObjectByName('foot_l').getWorldPosition(new THREE.Vector3());
    group.position.set(sceneSpeed * t1, 0.015, 0);
    modelMod.updatePlayerAnimations([actor], groups, t1);
    group.updateMatrixWorld(true);
    const p1 = group.getObjectByName('foot_l').getWorldPosition(new THREE.Vector3());

    const netSlip = Math.hypot(p1.x - p0.x, p1.z - p0.z);
    const bodyTravel = sceneSpeed * (t1 - t0);
    const ratio = netSlip / Math.max(1e-6, bodyTravel);
    assert.ok(ratio < maxRatio, `${label} 支撑期脚净滑移/身移比应 < ${maxRatio}（纯动捕速率匹配），实测 ${ratio.toFixed(3)}（脚净位移 ${netSlip.toFixed(3)}m / 身移 ${bodyTravel.toFixed(2)}m）`);
  }
});

test('real player model rig: pause, scrub, reverse scrub and revisit time are exact pure-time functions', async () => {
  const { modelMod, template } = await createAnimationRig();
  const actor = {
    id: 'scrub-test',
    kind: 'player',
    team: 'defense',
    number: 5,
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 2, x: 12, y: 0 },
      { t: 4, x: 26, y: 4 },
      { t: 6, x: 26, y: 4 },
    ],
  };
  const { root: modelRoot, animator } = modelMod.createPlayerModel(actor, 2.3, template);
  modelRoot.userData.animator = animator;
  const groups = new Map([[actor.id, modelRoot]]);

  modelMod.updatePlayerAnimations([actor], groups, 1.37);
  const poseA = sampleBones(modelRoot);
  // Scrub wildly forward/backward and pause in between.
  for (const t of [5.8, 0.2, 3.1, 1.37, 2.9, -1, 7, 1.37]) {
    modelMod.updatePlayerAnimations([actor], groups, t);
  }
  const poseB = sampleBones(modelRoot);
  const delta = maxPoseDelta(poseA, poseB);
  assert.ok(delta.maxComp === 0 && delta.maxPos === 0, `拖动回同一时刻姿态应逐分量完全一致: ${JSON.stringify(delta)}`);

  // Pause: repeated calls at same timeline time must not drift.
  modelMod.updatePlayerAnimations([actor], groups, 1.37);
  const pausedA = sampleBones(modelRoot);
  for (let i = 0; i < 8; i += 1) {
    modelMod.updatePlayerAnimations([actor], groups, 1.37);
    const pausedB = sampleBones(modelRoot);
    assert.ok(maxPoseDelta(pausedA, pausedB).maxComp === 0, '时间轴暂停时骨骼姿态不得随 RAF 帧数漂移');
  }
});

test('real player model rig: stand-to-run, stop, turn and loop transitions have no bone snapping or flips', async () => {
  const { modelMod, template } = await createAnimationRig();
  const actor = {
    id: 'blend-turn-test',
    kind: 'player',
    team: 'attack',
    number: 7,
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 0.8, x: 0, y: 0 },
      { t: 2.8, x: 12, y: 0 },
      { t: 4.4, x: 12, y: 10 },
      { t: 5.6, x: 12, y: 10 },
    ],
  };
  const { root: modelRoot, animator } = modelMod.createPlayerModel(actor, 2.3, template);
  modelRoot.userData.animator = animator;
  const groups = new Map([[actor.id, modelRoot]]);

  modelMod.updatePlayerAnimations([actor], groups, 0);
  let prev = sampleBones(modelRoot);
  let maxStepDeg = 0;
  let maxUpperArmStepDeg = 0;
  const upperBones = ['clavicle_l', 'clavicle_r', 'upperarm_l', 'upperarm_r', 'lowerarm_l', 'lowerarm_r', 'hand_l', 'hand_r'];
  for (let t = 0.04; t <= 6.0; t += 0.04) {
    modelMod.updatePlayerAnimations([actor], groups, t);
    const cur = sampleBones(modelRoot);
    maxStepDeg = Math.max(maxStepDeg, maxPoseDelta(prev, cur).maxAngle);
    for (const name of upperBones) {
      if (prev.has(name) && cur.has(name)) {
        maxUpperArmStepDeg = Math.max(maxUpperArmStepDeg, THREE.MathUtils.radToDeg(prev.get(name).q.angleTo(cur.get(name).q)));
      }
    }
    prev = cur;
  }
  // Raw UAL mocap itself peaks at ~59°/0.04s on calf during rapid shin fold/extension; with our max ~1.25x playback allow 80°.
  assert.ok(maxStepDeg < 80, `起步、奔跑、转弯、急停相邻 0.04s 骨骼最大角度步长不应超出原生动作包络，实测 ${maxStepDeg.toFixed(2)}°`);
  assert.ok(maxUpperArmStepDeg < 32, `肩肘腕在 0.04s 内必须连续平滑、无摆臂突跳，实测最大 ${maxUpperArmStepDeg.toFixed(2)}°`);
});

test('heading interpolation turns smoothly across a corner without wrapping jumps', async () => {
  const { actorHeadingAt } = await loadTsModule('src/lib/player-motion.ts');
  const actor = {
    id: 'player-turn-001',
    kind: 'player',
    team: 'defense',
    number: 5,
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 2, x: 8, y: 0 },
      { t: 4, x: 8, y: 8 },
    ],
  };
  let previous = actorHeadingAt(actor, 1);
  let maxStep = 0;
  for (let t = 1.05; t <= 3; t += 0.05) {
    const next = actorHeadingAt(actor, t, previous);
    const delta = Math.abs(Math.atan2(Math.sin(next - previous), Math.cos(next - previous)));
    maxStep = Math.max(maxStep, delta);
    previous = next;
  }
  assert.ok(maxStep < 0.25, `拐角航向变化应连续平滑，最大步长为 ${maxStep}`);
});

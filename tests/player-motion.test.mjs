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
  assert.match(modelSource, /new THREE\.SkinnedMesh/);
  assert.match(modelSource, /\.slerp\(/);
  assert.match(modelSource, /for \(const piece of \['shirt', 'shorts', 'socks', 'boots'\]/);
  assert.doesNotMatch(modelSource, /shirtLong|sleeveLength/);
  assert.match(modelSource, /Kit_gloves/);
  assert.match(modelSource, /actorGaitPhase/);
  assert.doesNotMatch(modelSource, /time \* runCadenceForSpeed/);
  assert.doesNotMatch(modelSource, /solvePose|setLimbDirection/);
  assert.match(canvasSource, /updatePlayerAnimations\(/);
  assert.match(canvasSource, /loadPlayerTemplate\(\)/);
});

test('real player model rig: knee fold, elbow flexion, torso lean, head stability and cycle motion', async () => {
  const { modelMod, motionMod, template } = await createAnimationRig();
  const tokenScale = 2.3;
  const unit = motionMod.unitScaleForTokenScale(tokenScale);

  for (const [label, bodySpeed, minPeakFlex, minHipForwardZ] of [
    ['jog', 2.9, 95, 0.18],
    ['sprint', 5.2, 95, 0.22],
  ]) {
    const actor = straightRunner(`rig-${label}`, bodySpeed * unit);
    const { root: modelRoot, animator } = modelMod.createPlayerModel(actor, tokenScale, template);
    modelRoot.userData.animator = animator;
    const groups = new Map([[actor.id, modelRoot]]);

    // Sample exact fractional global cycles via time sweep over one cycle duration.
    const period = 1 / motionMod.gaitCycleFrequencyForBodySpeed(bodySpeed);
    const tStart = 0.8;
    const samples = [];
    for (let i = 0; i < 48; i += 1) {
      const t = tStart + (i / 48) * period;
      modelMod.updatePlayerAnimations([actor], groups, t);
      modelRoot.updateMatrixWorld(true);
      const wp = (n) => modelRoot.getObjectByName(n).getWorldPosition(new THREE.Vector3());
      const flex = (a, b, c) => THREE.MathUtils.radToDeg(wp(b).sub(wp(a)).normalize().angleTo(wp(c).sub(wp(b)).normalize()));
      const hip = wp('thigh_l');
      const knee = wp('calf_l');
      const neck = wp('neck_01');
      const hipBase = wp('pelvis');
      samples.push({
        kl: flex('thigh_l', 'calf_l', 'foot_l'),
        kr: flex('thigh_r', 'calf_r', 'foot_r'),
        elbowL: flex('upperarm_l', 'lowerarm_l', 'hand_l'),
        elbowR: flex('upperarm_r', 'lowerarm_r', 'hand_r'),
        kneeLiftRelHipZ: knee.z - hip.z,
        footLiftY: wp('foot_l').y,
        torsoLeanForward: neck.z - hipBase.z,
        headModelY: modelRoot.getObjectByName('Head').parent
          ? (() => {
              const visual = animator.visual;
              return visual.worldToLocal(wp('Head')).y;
            })()
          : wp('Head').y,
        handLZ: wp('hand_l').z,
      });
    }
    const rng = (k) => [Math.min(...samples.map((s) => s[k])), Math.max(...samples.map((s) => s[k]))];
    assert.ok(rng('kl')[1] > minPeakFlex, `${label} 左腿摆动峰值屈膝角应大于 ${minPeakFlex}°，实测 ${rng('kl')}`);
    assert.ok(rng('kr')[1] > minPeakFlex, `${label} 右腿摆动峰值屈膝角应大于 ${minPeakFlex}°，实测 ${rng('kr')}`);
    assert.ok(rng('kl')[0] < 25 && rng('kr')[0] < 25, `${label} 支撑蹬伸/落地阶段应有较伸膝姿态: ${rng('kl')}`);
    assert.ok(rng('kneeLiftRelHipZ')[1] > minHipForwardZ, `${label} 摆动腿应有明显向前抬膝位移: ${rng('kneeLiftRelHipZ')}`);
    assert.ok(rng('elbowL')[0] > 55 && rng('elbowL')[1] < 125, `${label} 肘部应保持自然屈曲范围而非僵直或过折: ${rng('elbowL')}`);
    assert.ok(rng('handLZ')[1] - rng('handLZ')[0] > 0.55, `${label} 手臂应有明显前后摆幅: ${rng('handLZ')}`);
    assert.ok(rng('torsoLeanForward')[0] > 0.06, `${label} 躯干应适度前倾: ${rng('torsoLeanForward')}`);
    assert.ok(rng('headModelY')[1] - rng('headModelY')[0] < 0.2, `${label} 头部高度起伏应克制（模型尺度峰峰值 < 0.20m）: ${rng('headModelY')}`);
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

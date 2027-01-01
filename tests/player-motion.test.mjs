import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadMotion() {
  const result = await build({
    entryPoints: [path.join(root, 'src', 'lib', 'player-motion.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

test('actor motion speed follows the current trajectory segment', async () => {
  const { actorMotionSpeed } = await loadMotion();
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

test('standing and running blend smoothly across the speed thresholds', async () => {
  const { runBlendForSpeed } = await loadMotion();

  assert.equal(runBlendForSpeed(0), 0);
  assert.equal(runBlendForSpeed(0.15), 0);
  assert.ok(runBlendForSpeed(0.5) > 0.4 && runBlendForSpeed(0.5) < 0.6);
  assert.equal(runBlendForSpeed(0.9), 1);
  assert.equal(runBlendForSpeed(12), 1);
});

test('running cadence rises with speed and is capped for fast transitions', async () => {
  const { runCadenceForSpeed } = await loadMotion();

  assert.equal(runCadenceForSpeed(0), 0);
  assert.ok(runCadenceForSpeed(2) > runCadenceForSpeed(1));
  assert.equal(runCadenceForSpeed(100), 2.2);
});

test('the bundled athlete model is a small licensed rigged glTF asset', () => {
  const modelPath = path.join(root, 'public', 'models', 'players', 'player-athlete.glb');
  const licensePath = path.join(root, 'public', 'models', 'players', 'LICENSE.txt');
  assert.equal(existsSync(modelPath), true);
  assert.equal(existsSync(licensePath), true);
  assert.ok(statSync(modelPath).size < 1_000_000);
  const header = readFileSync(modelPath).subarray(0, 4).toString('utf8');
  assert.equal(header, 'glTF');
  assert.match(readFileSync(licensePath, 'utf8'), /CC0 1\.0/);
});

test('players use cloned rigged models with clothing pieces and timeline motion', () => {
  const modelSource = readFileSync(path.join(root, 'src', 'lib', 'player-model.ts'), 'utf8');
  const canvasSource = readFileSync(path.join(root, 'src', 'components', 'TacticsCanvas.tsx'), 'utf8');
  assert.match(modelSource, /GLTFLoader/);
  assert.match(modelSource, /cloneSkeleton/);
  assert.match(modelSource, /new THREE\.SkinnedMesh/);
  assert.match(modelSource, /'upperarm_l'/);
  assert.match(modelSource, /'calf_l'/);
  assert.match(modelSource, /for \(const piece of \['shirt', 'shorts', 'socks', 'boots'\]/);
  assert.doesNotMatch(modelSource, /shirtLong|sleeveLength/);
  assert.match(modelSource, /Kit_gloves/);
  assert.match(modelSource, /actorGaitPhase/);
  assert.doesNotMatch(modelSource, /time \* runCadenceForSpeed/);
  assert.match(canvasSource, /updatePlayerAnimations\(/);
  assert.match(canvasSource, /loadPlayerTemplate\(\)/);
});

test('stride phase integrates ground distance and stays fixed when standing or revisiting a time', async () => {
  const { actorStridePhase, strideLengthForSpeed } = await loadMotion();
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
  assert.ok(strideLengthForSpeed(8, 1) > strideLengthForSpeed(1, 1), '速度越快步幅越大');
});

test('gait parameters encode forward lean, counter-rotation and ankle/hip amplitude scaling with speed', async () => {
  const { gaitPoseForSpeed } = await loadMotion();
  const slow = gaitPoseForSpeed(1, 0, 1);
  const fast = gaitPoseForSpeed(8, 0, 1);
  assert.ok(fast.torsoLean > slow.torsoLean);
  assert.ok(fast.hipSwing > slow.hipSwing);
  assert.ok(fast.armSwing > slow.armSwing);
  assert.ok(fast.pelvisYaw > 0 && fast.shoulderYaw > 0, '髋与肩参数反向作用由动画层反向相位实现');
  assert.equal(gaitPoseForSpeed(0, 1.2).blend, 0);
});

test('heading interpolation turns smoothly across a corner without wrapping jumps', async () => {
  const { actorHeadingAt } = await loadMotion();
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

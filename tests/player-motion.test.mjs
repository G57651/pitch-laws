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
  assert.match(canvasSource, /updatePlayerAnimations\(/);
  assert.match(canvasSource, /loadPlayerTemplate\(\)/);
});

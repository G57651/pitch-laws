import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadModule(source) {
  const result = await build({
    stdin: { contents: source, resolveDir: root, loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

const motion = await loadModule(`
  export * from './src/lib/ball-motion.ts';
  export * as THREE from 'three';
`);

function close(a, b, tolerance = 1e-4) {
  assert.ok(Math.abs(a - b) <= tolerance, `expected ${a} ≈ ${b}`);
}

test('ball rolls forward with axis perpendicular to travel and angle = distance / radius', () => {
  const { ballRollStateAt, THREE } = motion;
  const radius = 0.4;
  const actor = {
    id: 'ball-rolling-1',
    kind: 'ball',
    team: 'ball',
    number: 0,
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 10, x: 20, y: 0 },
    ],
  };
  // 在 t=0.4 走过 0.8m，对应转角 θ = 0.8 / 0.4 = 2 rad；用 t=0.2 走过 0.4m，θ = 1 rad 避免周期歧义。
  const state = ballRollStateAt(actor, 0.2, radius);
  close(state.point.x, 0.4);
  close(state.traveledDistance, 0.4);

  const top = new THREE.Vector3(0, 1, 0).applyQuaternion(state.quaternion);
  // 向 +X 纯滚动时顶部点应向前（+X）倾斜，且旋转轴在世界 XZ 平面内与速度垂直。
  close(top.x, Math.sin(1), 1e-4);
  close(top.y, Math.cos(1), 1e-4);
  close(top.z, 0, 1e-5);
});

test('rolling axis is perpendicular to diagonal direction and reverses when direction reverses', () => {
  const { ballRollStateAt, THREE } = motion;
  const diagonal = {
    id: 'ball-diag-001',
    kind: 'ball',
    team: 'ball',
    number: 0,
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 2, x: 6, y: 8 },
    ],
  };
  const s0 = ballRollStateAt(diagonal, 0.02, 0.5);
  const s1 = ballRollStateAt(diagonal, 0.12, 0.5);
  const dq = s1.quaternion.clone().multiply(s0.quaternion.clone().invert()).normalize();
  const angle = 2 * Math.acos(Math.min(1, Math.abs(dq.w)));
  const axis = new THREE.Vector3(dq.x, dq.y, dq.z);
  if (dq.w < 0) axis.negate();
  axis.normalize();
  close(axis.length(), 1, 1e-4);
  close(axis.y, 0, 1e-4, '旋转轴必须水平（垂直于竖直方向）');
  const dir = new THREE.Vector3(6, 0, 8).normalize();
  close(axis.dot(dir), 0, 1e-4, '旋转轴必须垂直于运动方向');
  const expectedAngle = (s1.traveledDistance - s0.traveledDistance) / 0.5;
  close(angle, expectedAngle, 1e-4);

  const reverse = { ...diagonal, waypoints: [{ t: 0, x: 6, y: 0 }, { t: 4, x: 0, y: 0 }] };
  const r1 = ballRollStateAt(reverse, 0.2, 0.5).quaternion;
  const top = new THREE.Vector3(0, 1, 0).applyQuaternion(r1);
  assert.ok(top.x < -0.1, '向 -X 运动时顶部向 -X 转动');
});

test('ball orientation is deterministic on pause plateau and scrubbing backwards/forwards', () => {
  const { ballRollStateAt } = motion;
  const actor = {
    id: 'ball-pause-001',
    kind: 'ball',
    team: 'ball',
    number: 0,
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 2, x: 6, y: 3 },
      { t: 5, x: 6, y: 3 },
    ],
  };
  const p2 = ballRollStateAt(actor, 2.5, 0.3);
  const p4 = ballRollStateAt(actor, 4.8, 0.3);
  assert.deepEqual(p2.point, { x: 6, y: 3 });
  assert.deepEqual(p4.point, { x: 6, y: 3 });
  assert.deepEqual(p2.quaternion.toArray(), p4.quaternion.toArray(), '静止平台期不得继续自转');

  const forwardVisit = ballRollStateAt(actor, 1.4, 0.3).quaternion.toArray();
  ballRollStateAt(actor, 6, 0.3);
  ballRollStateAt(actor, 0.3, 0.3);
  const afterScrub = ballRollStateAt(actor, 1.4, 0.3).quaternion.toArray();
  assert.deepEqual(afterScrub, forwardVisit, '来回拖动时间轴后同一时刻朝向必须完全一致');
});

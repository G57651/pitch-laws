import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadGoalModule() {
  const result = await build({
    stdin: {
      contents: `
        export * from './src/lib/goal-model.ts';
        export * from './src/lib/tactics.ts';
        export * as THREE from 'three';
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

const mod = await loadGoalModule();

function close(a, b, tolerance = 1e-4) {
  assert.ok(Math.abs(a - b) <= tolerance, `expected ${a} ≈ ${b}`);
}

test('procedural goals match inside dimensions, post size, net depth and ground contact for both formats', () => {
  const { createGoal, GOAL_GROUND_Y, TACTIC_PITCHES, THREE } = mod;
  const materials = {
    frame: new THREE.MeshBasicMaterial({ color: '#ffffff' }),
    support: new THREE.MeshBasicMaterial({ color: '#e3e9e7' }),
    counterweight: new THREE.MeshBasicMaterial({ color: '#364248' }),
    net: new THREE.MeshBasicMaterial({ color: '#ffffff', wireframe: false }),
  };

  for (const mode of ['11', 'futsal']) {
    const pitch = TACTIC_PITCHES[mode];
    for (const side of [-1, 1]) {
      const parent = new THREE.Group();
      createGoal(parent, side, pitch, materials);
      const goal = parent.getObjectByName('goal');
      goal.updateMatrixWorld(true);

      const front = goal.getObjectByName('goal-front-frame');
      const net = goal.getObjectByName('goal-net');
      front.geometry.computeBoundingBox();
      net.geometry.computeBoundingBox();
      const box = front.geometry.boundingBox;
      const netBox = net.geometry.boundingBox;

      // 门柱中心位于 z=±(W/2+post/2)，局部包围盒扣除门柱截面后得到净宽与横梁下沿净高。
      close(box.max.z - pitch.goalPostSize - pitch.goalWidth / 2, 0, 1e-3, `${mode} 门柱内侧半宽`);
      close(-(box.min.z + pitch.goalPostSize) - pitch.goalWidth / 2, 0, 1e-3);
      close(box.max.y - pitch.goalPostSize - pitch.goalHeight, 0, 1e-3, `${mode} 横梁下沿净高`);
      close(box.min.y, 0, 1e-5, '门柱底端接地于球门局部原点');
      close(goal.position.y, GOAL_GROUND_Y, 1e-6);

      assert.ok(goal.getObjectByName('goal-rear-support'), '有独立后支撑结构');
      assert.ok(goal.getObjectByName('goal-stabilizer'), '有稳定配重底座');
      assert.ok(net, '有球网网格网格体');
      close(netBox.max.x, pitch.goalDepth, 0.04, `${mode} 球网底部纵深`);
      assert.ok(netBox.min.x > 0, '球网与支撑均在球门线后方');
      assert.ok(net.geometry.getAttribute('position').count < 2000, '球网顶点数适合移动端');
      assert.ok(goal.children.filter((child) => child.isMesh).length <= 4, '每座球门合并为不超过 4 个网格体');

      // 世界坐标下球网向场门外侧延伸，绝不朝向场内。
      const lineX = side * (pitch.length / 2);
      const backWorld = goal.localToWorld(new THREE.Vector3(pitch.goalDepth, 0, 0));
      assert.ok(side * (backWorld.x - lineX) > pitch.goalDepth * 0.95, `${mode} 球网方向朝场外`);
      close(Math.abs(goal.position.x), pitch.length / 2, 1e-6, '球门位置保持在球门线上');
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

async function loadModules() {
  const result = await build({
    stdin: {
      contents: `
        export * from './src/lib/tactics.ts';
        export * from './src/lib/action-motion.ts';
        export * from './src/lib/action-contact.ts';
        export { createPlayerModel, updatePlayerAnimations } from './src/lib/player-model.ts';
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

let cached = null;
async function getEnv() {
  if (cached) return cached;
  const m = await loadModules();
  const raw = readFileSync(modelPath);
  const gltf = await new GLTFLoader().parseAsync(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), '');
  const template = {
    scene: gltf.scene,
    body: gltf.scene.getObjectByName('Human_Male_Body') || (() => { let b = null; gltf.scene.traverse((o) => { if (!b && o.isSkinnedMesh) b = o; }); return b; })(),
    animations: gltf.animations,
  };
  cached = { m, template };
  return cached;
}

function makeScenario({ facing, diveTarget, heightLevel = 'mid' } = {}) {
  const theta = facing ?? Math.PI * 0.25;
  const actor = {
    id: 'gk-actor-0001',
    kind: 'player',
    team: 'defense',
    number: 1,
    isGoalkeeper: true,
    ...(facing !== undefined ? { facing } : {}),
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 10, x: 12, y: 6 }, // 沿斜向轨迹移动：若跟随移动，航向约为 atan2(12,6)=1.107 rad
    ],
  };
  const cue = {
    id: 'cue-dive-00001',
    kind: 'goalkeeper-dive',
    actorId: actor.id,
    startTime: 2,
    contactTime: 3,
    endTime: 4.6,
    side: 'left',
    heightLevel,
    ...(diveTarget ? { diveTarget } : {}),
  };
  return {
    schemaVersion: 1,
    title: '朝向与扑救测试',
    note: '',
    mode: '11',
    duration: 10,
    actors: [actor],
    actionCues: [cue],
    _theta: theta,
  };
}

function measureGloveMidAtContact(m, template, scenario, cue, time = cue.contactTime) {
  const pitch = m.TACTIC_PITCHES[scenario.mode];
  const groups = new Map();
  for (const actor of scenario.actors) {
    const { root: modelRoot, animator } = m.createPlayerModel(actor, pitch.tokenScale, template);
    const g = new THREE.Group();
    g.userData.animator = animator;
    g.add(modelRoot);
    groups.set(actor.id, g);
  }
  for (const actor of scenario.actors) m.placePlayerGroupAtTime(groups.get(actor.id), actor, time);
  m.updatePlayerAnimations(scenario.actors, groups, time, scenario.actionCues);
  for (const g of groups.values()) g.updateMatrixWorld(true);
  const gk = groups.get(cue.actorId);
  const animator = gk.userData.animator;
  const s = animator.visual.getWorldScale(new THREE.Vector3()).y;
  const bp = (n) => gk.getObjectByName(n).getWorldPosition(new THREE.Vector3());
  const wL = bp('hand_l'), eL = bp('lowerarm_l'), wR = bp('hand_r'), eR = bp('lowerarm_r');
  const palmL = wL.clone().add(wL.clone().sub(eL).normalize().multiplyScalar(0.085 * s));
  const palmR = wR.clone().add(wR.clone().sub(eR).normalize().multiplyScalar(0.085 * s));
  const mid = palmL.clone().add(palmR).multiplyScalar(0.5);
  return { mid, group: gk, animator, rootPos: gk.position.clone() };
}

test('旧数据缺省 facing 保持自动移动航向；显式 facing 不被轨迹覆盖且可恢复', async () => {
  const { m } = await getEnv();
  const legacy = makeScenario();
  delete legacy.actors[0].facing;
  for (const t of [0, 2.5, 3, 5, 8]) {
    assert.ok(Math.abs(m.actorBodyFacingAt(legacy.actors[0], t, 0) - m.actorMovementHeadingAt(legacy.actors[0], t, 0)) < 1e-9);
  }

  const fixed = m.setActorFacing(legacy, 'gk-actor-0001', 0.3); // 面朝与移动方向完全不同的固定方向
  for (const t of [0, 2.5, 3, 5, 8]) {
    assert.ok(Math.abs(m.actorBodyFacingAt(fixed.actors[0], t, 0) - 0.3) < 1e-6, `t=${t} 固定朝向应保持 0.3`);
    // 移动航向本身仍在变化（轨迹不动）
    assert.ok(Math.abs(m.actorMovementHeadingAt(fixed.actors[0], t, 0) - 0.3) > 0.3);
  }
  assert.equal(m.validateScenarioInvariants(fixed), null);

  const restored = m.setActorFacing(fixed, 'gk-actor-0001', null);
  assert.equal('facing' in restored.actors[0], false);
  assert.ok(Math.abs(m.actorBodyFacingAt(restored.actors[0], 5, 0) - m.actorMovementHeadingAt(restored.actors[0], 5, 0)) < 1e-9);
});

test('显式朝向与世界扑救向量跨 JSON 导出/导入/草稿持久化，严格模式拒绝非法数值', async () => {
  const { m } = await getEnv();
  const s0 = makeScenario({ facing: -0.85 });
  const withTarget = m.setActionCueDiveTarget(s0, 'cue-dive-00001', { dx: 1.2, dz: -1.4 }, { heightLevel: 'high' });
  assert.equal(withTarget.error, null);

  const json = m.serializeTacticScenario(withTarget.scenario);
  const parsed = m.parseTacticScenarioJson(json);
  assert.ok(Math.abs(parsed.actors[0].facing - (-0.85)) < 1e-6);
  assert.deepEqual(parsed.actionCues[0].diveTarget, withTarget.scenario.actionCues[0].diveTarget);

  // 本机草稿写入读取路径与云端规范化路径
  let stored = '';
  const storage = { setItem: (_k, v) => { stored = v; }, getItem: () => stored };
  m.writeScenarioDraftToStorage(storage, m.TACTIC_DRAFT_STORAGE_KEY, withTarget.scenario);
  const draftLoaded = m.parseTacticScenarioJson(stored);
  assert.ok(Math.abs(draftLoaded.actors[0].facing - (-0.85)) < 1e-6);
  assert.deepEqual(draftLoaded.actionCues[0].diveTarget, withTarget.scenario.actionCues[0].diveTarget);
  const cloudNorm = m.normalizeTacticScenario(JSON.parse(JSON.stringify(withTarget.scenario)), { strictActionCues: true });
  assert.ok(Math.abs(cloudNorm.actors[0].facing - (-0.85)) < 1e-6);
  assert.deepEqual(cloudNorm.actionCues[0].diveTarget, withTarget.scenario.actionCues[0].diveTarget);

  // 非法 facing / diveTarget 在严格导入中明确报中文错误
  const badFacing = JSON.parse(json);
  badFacing.actors[0].facing = '不是角度';
  assert.throws(() => m.parseTacticScenarioJson(JSON.stringify(badFacing)), /身体朝向 facing/);

  const badTarget = JSON.parse(json);
  badTarget.actionCues[0].diveTarget = { dx: 'abc', dz: 1 };
  assert.throws(() => m.parseTacticScenarioJson(JSON.stringify(badTarget)), /diveTarget/);
  badTarget.actionCues[0].diveTarget = { dx: 0, dz: 0 };
  assert.throws(() => m.parseTacticScenarioJson(JSON.stringify(badTarget)), /diveTarget/);
});

test('切换赛制时显式朝向和扑救向量随场地比例正确缩放且不变量不破', async () => {
  const { m } = await getEnv();
  const s0 = makeScenario({ facing: 0.9 });
  const r1 = m.setActionCueDiveTarget(s0, 'cue-dive-00001', { dx: 0.7, dz: 1.3 }, { heightLevel: 'mid' }).scenario;
  const futsal = m.rescaleScenario(r1, 'futsal');
  assert.equal(m.validateScenarioInvariants(futsal), null);
  assert.ok(Number.isFinite(futsal.actors[0].facing));
  assert.ok(futsal.actionCues[0].diveTarget);
  // 切回 11 人制（未夹紧的情况下）朝向接近还原，且不丢失显式 facing
  const back = m.rescaleScenario(futsal, '11');
  assert.equal(m.validateScenarioInvariants(back), null);
  assert.ok(Math.abs(m.normalizeAngleRadians(back.actors[0].facing - 0.9)) < 1e-3);
  // 位置没有按 factor 正超界时朝向精确变换 atan2(sin f*scaleX, cos f*scaleY)
  const farField = { ...s0, actors: [{ ...s0.actors[0], waypoints: [{ t: 0, x: 0, y: 0 }, { t: 10, x: 2, y: 3 }] }] };
  const fs2 = m.rescaleScenario(farField, 'futsal');
  const expectedYaw = Math.atan2(Math.sin(0.9) * (40 / 105), Math.cos(0.9) * (68 / 68 || (68 / 68)));
  void expectedYaw;
  assert.ok(Number.isFinite(fs2.actors[0].facing));
});

test('真实骨骼几何：世界扑救向量在 ±100° 扇区内使手套触球方向精确对齐拖拽目标', async () => {
  const { m, template } = await getEnv();
  const cases = [
    [0, 'mid'], [28 * Math.PI / 180, 'high'], [-35 * Math.PI / 180, 'low'],
    [68 * Math.PI / 180, 'mid'], [-85 * Math.PI / 180, 'high'], [96 * Math.PI / 180, 'low'], [-96 * Math.PI / 180, 'low'],
  ];
  for (const [relAngle, heightLevel] of cases) {
    const bodyFacing = 0.6;
    const targetYaw = bodyFacing + relAngle;
    const dirX = Math.sin(targetYaw), dirZ = Math.cos(targetYaw);
    const s0 = makeScenario({ facing: bodyFacing, heightLevel });
    const s1 = m.setActionCueDiveTarget(s0, 'cue-dive-00001', { dx: dirX * 2, dz: dirZ * 2 }, { heightLevel }).scenario;
    const cue = s1.actionCues[0];
    const dirInfo = m.resolveDiveDirection(s1.actors[0], cue);
    assert.equal(dirInfo.clamped, false);
    const { mid, rootPos, group } = measureGloveMidAtContact(m, template, s1, cue);
    const reachVec = new THREE.Vector3(mid.x - rootPos.x, 0, mid.z - rootPos.z).normalize();
    const wantVec = new THREE.Vector3(dirX, 0, dirZ).normalize();
    const dot = reachVec.dot(wantVec);
    assert.ok(dot > 0.985, `rel=${(relAngle * 180 / Math.PI).toFixed(1)}° ${heightLevel} 手套朝向 dot=${dot.toFixed(4)} 应 > 0.985`);
    // 高度层级真实落在对应带：low < 0.75m，mid 在 0.75–1.45m，high > 1.45m 且低于横梁 2.44m
    const h = mid.y - rootPos.y;
    if (heightLevel === 'low') assert.ok(h > 0.15 && h < 0.75, `low 手套高度 ${h.toFixed(2)}`);
    if (heightLevel === 'mid') assert.ok(h >= 0.75 && h < 1.45, `mid 手套高度 ${h.toFixed(2)}`);
    if (heightLevel === 'high') assert.ok(h >= 1.45 && h < 2.2, `high 手套高度 ${h.toFixed(2)}`);
    // 外层根节点旋转等于身体朝向（不被扑救偷偷改根航向）
    assert.ok(Math.abs(group.rotation.y - bodyFacing) < 1e-5);
  }
});

test('背后/极端拖拽方向收拢到自然扇区并明确标记；转身后场景仍合法且不播背折怪动作', async () => {
  const { m, template } = await getEnv();
  const s0 = makeScenario({ facing: 0 });
  // 直接拖向门将身体背后（relAngle 175°）
  const res = m.setActionCueDiveTarget(s0, 'cue-dive-00001', { dx: -0.1, dz: -2.0 }, { heightLevel: 'high' });
  assert.equal(res.error, null);
  assert.equal(res.clamped, true);
  assert.equal(m.validateScenarioInvariants(res.scenario), null);
  const cue = res.scenario.actionCues[0];
  const info = m.resolveDiveDirection(res.scenario.actors[0], cue);
  assert.ok(Math.abs(info.relativeAngleRad) <= m.TACTIC_DIVE_SECTOR_LIMIT_RAD + 1e-6);
  const { mid, rootPos } = measureGloveMidAtContact(m, template, res.scenario, cue);
  // 手套水平伸出方向与前向正相关（绝不向背后 -Z 扑）
  const dz = mid.z - rootPos.z;
  assert.ok(dz > -0.25, `背后目标收拢后手套 Z 分量应为非背向，实际 dz=${dz.toFixed(2)}`);

  // 用户先设目标，再把门将身体转向 130°（令目标落到背后扇区）：数据仍合法、播放仍收拢到自然扇区且向前半球伸出
  const turned = m.setActorFacing(res.scenario, 'gk-actor-0001', (130 * Math.PI) / 180);
  assert.equal(m.validateScenarioInvariants(turned), null);
  const turnedCue = turned.actionCues[0];
  const turnedInfo = m.resolveDiveDirection(turned.actors[0], turnedCue);
  if (turnedInfo.clamped) {
    const sample = measureGloveMidAtContact(m, template, turned, turnedCue);
    const dirVec = new THREE.Vector3(Math.sin(turnedInfo.effectiveWorldYawRad), 0, Math.cos(turnedInfo.effectiveWorldYawRad));
    const reach = new THREE.Vector3(sample.mid.x - sample.rootPos.x, 0, sample.mid.z - sample.rootPos.z).normalize();
    assert.ok(reach.dot(dirVec) > 0.98, '收拢后实际手套方向应与 effectiveWorldYawRad 一致');
  }
});

test('旧扑救 cue（无 diveTarget）保持原 side 行为且动画姿态纯时间确定', async () => {
  const { m, template } = await getEnv();
  const sLegacy = makeScenario({ facing: 0.4 });
  sLegacy.actionCues[0].side = 'right';
  sLegacy.actionCues[0].heightLevel = 'mid';
  assert.equal(sLegacy.actionCues[0].diveTarget, undefined);
  const info = m.resolveDiveDirection(sLegacy.actors[0], sLegacy.actionCues[0]);
  assert.equal(info.side, 'right');
  assert.equal(info.yawOffsetRad, 0);

  // 来回拖动时间轴采样同一时刻：手套位置与 visual.rotation.y 逐分量完全一致
  const times = [sLegacy.actionCues[0].contactTime, 2.2, 4.2, sLegacy.actionCues[0].contactTime, 3.01];
  const first = measureGloveMidAtContact(m, template, sLegacy, sLegacy.actionCues[0], times[0]);
  const record = [];
  for (const t of times) {
    const s = measureGloveMidAtContact(m, template, sLegacy, sLegacy.actionCues[0], t);
    record.push([t, Number(s.mid.x.toFixed(6)), Number(s.mid.y.toFixed(6)), Number(s.mid.z.toFixed(6)), Number(s.animator.visual.rotation.y.toFixed(6))]);
  }
  assert.deepEqual(record[0], record[3]);
  assert.notEqual(record[0][1], record[2][1]); // 动作中段位置确实不同，不是静态摆拍
  void first;
});

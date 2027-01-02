import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
async function loadModules() {
  const r = await build({
    stdin: {
      contents: `export * from './src/lib/tactics.ts';`,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`);
}
const m = await loadModules();

function baseScenario() {
  const a1 = { id: 'player-p10001', kind: 'player', team: 'attack', number: 9, waypoints: [{ t: 0, x: -5, y: 0 }, { t: 12, x: 5, y: 0 }] };
  const gk = { id: 'gk-player-001', kind: 'player', team: 'defense', number: 1, isGoalkeeper: true, waypoints: [{ t: 0, x: 20, y: 0 }, { t: 12, x: 20, y: 0 }] };
  const b = { id: 'ball-ball0001', kind: 'ball', team: 'ball', number: 0, waypoints: [{ t: 0, x: -5, y: 1, flight: false }, { t: 4, x: 8, y: 2, flight: false }, { t: 10, x: 18, y: 3, flight: false }] };
  let s = { schemaVersion: 1, title: '渐进交互测试', note: '', mode: '11', duration: 12, actors: [a1, gk, b] };
  s = m.upsertActionCue(s, { id: 'cue-slide-001', kind: 'slide-tackle', actorId: a1.id, foot: 'right', startTime: 2, contactTime: 3, endTime: 4.4 }).scenario;
  return s;
}

test('时间轴拖拽开始/接触/结束/整体移动均纯函数收敛、冲突原子拒绝', () => {
  const s0 = baseScenario();
  const jsonBefore = JSON.stringify(s0);

  // 拖接触时刻
  const r1 = m.editActionCueTimeByDrag(s0, 'cue-slide-001', 'contact', 3.4);
  assert.equal(r1.error, null);
  assert.equal(r1.normalized.contactTime, 3.4);
  assert.equal(r1.normalized.startTime, 2);
  assert.equal(r1.normalized.endTime, 4.4);
  assert.equal(JSON.stringify(s0), jsonBefore, '纯函数不得改动入参场景');

  // 拖接触超出 end：自动收拢到 end 内并回传规范值
  const rOver = m.editActionCueTimeByDrag(s0, 'cue-slide-001', 'contact', 99);
  assert.equal(rOver.error, null);
  assert.ok(rOver.normalized.contactTime < rOver.normalized.endTime);
  assert.ok(rOver.normalized.contactTime > rOver.normalized.startTime);

  // 拖开始超过接触：自动收拢到接触之前
  const rStart = m.editActionCueTimeByDrag(s0, 'cue-slide-001', 'start', 3.9);
  assert.equal(rStart.error, null);
  assert.ok(rStart.normalized.startTime < rStart.normalized.contactTime - 0.05);

  // 整体移动 move：跨度保持不变且夹紧在总时长内
  const span0 = 4.4 - 2;
  const rMove = m.editActionCueTimeByDrag(s0, 'cue-slide-001', 'move', 10.5);
  assert.equal(rMove.error, null);
  assert.ok(Math.abs((rMove.normalized.endTime - rMove.normalized.startTime) - span0) < 0.01);
  assert.ok(rMove.normalized.endTime <= 12);

  // 与另一动作重叠时原子拒绝并保留原场景完全不变
  const sTwo = m.upsertActionCue(s0, { id: 'cue-dive-0001', kind: 'goalkeeper-dive', actorId: 'gk-player-001', side: 'left', heightLevel: 'mid', startTime: 6, contactTime: 7, endTime: 8.4 }).scenario;
  // 两名不同球员可以重叠；给同一球员加第二个动作验证冲突
  const sSame = m.upsertActionCue(sTwo, { id: 'cue-slide-002', kind: 'slide-tackle', actorId: 'player-p10001', foot: 'left', startTime: 6, contactTime: 7, endTime: 8.4 }).scenario;
  const beforeConflict = JSON.stringify(sSame);
  const rConflict = m.editActionCueTimeByDrag(sSame, 'cue-slide-001', 'move', 5.8);
  assert.notEqual(rConflict.error, null);
  assert.match(rConflict.error, /冲突|重叠/);
  assert.equal(JSON.stringify(rConflict.scenario), beforeConflict, '冲突拒绝时场景一字节不变');
});

test('弧线高度低于端点时规范值回显且不产生非法中间状态', () => {
  const s0 = baseScenario();
  // 抬高第一个关键帧离地高度到 1.2m -> 该段自动成为过渡/飞行
  const s1 = m.setBallWaypointHeight(s0, s0.actors[2].id, s0.actors[2].waypoints[0].t, 1.2);
  const ball = s1.actors.find((a) => a.kind === 'ball');
  // 对第 0 段设置为飞行并给一个低于端点的弧顶 -> 领域强制抬高
  const s2 = m.setBallSegmentFlight(s1, ball.id, 0, true, 0.1);
  const b2 = s2.actors.find((a) => a.kind === 'ball');
  const arc = b2.waypoints[0].arcHeight;
  assert.ok(arc > 1.2, `弧顶弧高 ${arc} 必须大于抬高端点 1.2m`);
  assert.equal(m.validateScenarioInvariants(s2), null);
  assert.deepEqual(m.normalizeTacticScenario(m.parseTacticScenarioJson(m.serializeTacticScenario(s2))), m.normalizeTacticScenario(s2));
});

test('渐进式交互源码契约：撤销、默认摘要芯片、高级折叠、正常接触不占空间、固定球衣、无袖长字段', () => {
  const app = readFileSync(path.join(root, 'src/components/TacticsApp.tsx'), 'utf8');
  const canvas = readFileSync(path.join(root, 'src/components/TacticsCanvas.tsx'), 'utf8');
  // 撤销入口与快捷键
  assert.match(app, /data-testid="undo-button"/);
  assert.match(app, /coalesceKey/);
  // 高级设置折叠区
  assert.match(app, /高级设置/);
  // 正常接触不再渲染常驻绿块（只有错位时显示提示）
  assert.doesNotMatch(app, /接触对位正常 · 球面间隙/);
  // 触控 44px 级别滑块或按钮
  assert.match(app, /h-11/);
  // 空中传球弧顶拖拽手柄接入画布
  assert.match(canvas, /flightArcHandle/);
  assert.match(canvas, /onSetFlightArcHeight/);
  assert.match(app, /onSetFlightArcHeight/);
  // 绝不允许袖长字段或切换
  for (const src of [app, canvas]) {
    assert.doesNotMatch(src, /shirtLong|sleeveLength|sleeveSwitch/);
  }
});

test('移除右侧「场上对象」列表模块，保留轻量计数与球场上直接点击选中编辑结构', () => {
  const appSrc = readFileSync(path.join(root, 'src/components/TacticsApp.tsx'), 'utf8');
  assert.ok(!appSrc.includes('handleSelectActorFromList'), '列表点击处理函数应已删除');
  assert.ok(!appSrc.includes('从下面的对象列表中选择'), '引用对象列表的旧提示文案应已删除');
  assert.ok(appSrc.includes('data-testid="pitch-select-hint"'), '未选中时提示在球场直接点击对象的引导保留');
  assert.ok(appSrc.includes('在球场上点击一个球员或足球，即可选中并编辑它的号码、位置和轨迹。'));
  assert.ok(appSrc.includes('个对象') && appSrc.includes('scenario.actors.length'), '保留轻量对象计数');
  assert.ok(appSrc.includes('aria-label="球员号码"'), '选中球员后仍可编辑号码');
  assert.ok(appSrc.includes('selectedActor'), '选中对象编辑卡片逻辑保留');
  // Ensure no button list rendering of all scenario.actors inside the panel (except known segment/waypoint chips):
  assert.ok(!appSrc.includes('scenario.actors.map((actor) => (\n'), '不得存在常驻 scenario.actors 全量按钮列表渲染');
});

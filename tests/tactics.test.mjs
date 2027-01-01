import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadTactics() {
  const result = await build({
    entryPoints: [path.join(root, 'src', 'lib', 'tactics.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

test('actor position is linearly interpolated between keyframes and held outside them', async () => {
  const { actorPointAt } = await loadTactics();
  const actor = {
    id: 'player-123456',
    kind: 'player',
    team: 'attack',
    number: 9,
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 4, x: 20, y: 10 },
    ],
  };

  assert.deepEqual(actorPointAt(actor, -1), { x: 0, y: 0 });
  assert.deepEqual(actorPointAt(actor, 2), { x: 10, y: 5 });
  assert.deepEqual(actorPointAt(actor, 8), { x: 20, y: 10 });
});

test('upserting a waypoint updates the current time and clamps to the pitch', async () => {
  const { upsertWaypoint, TACTIC_PITCHES } = await loadTactics();
  const pitch = TACTIC_PITCHES['11'];
  const actor = {
    id: 'player-123456',
    kind: 'player',
    team: 'attack',
    number: 9,
    waypoints: [{ t: 2, x: 0, y: 0 }],
  };
  const moved = upsertWaypoint(actor, 2, { x: 999, y: -999 }, '11', 8);

  assert.equal(moved.waypoints.length, 1);
  assert.equal(moved.waypoints[0].t, 2);
  assert.equal(moved.waypoints[0].x, pitch.length / 2 - Math.min(pitch.length * 0.012, 0.8));
  assert.equal(moved.waypoints[0].y, -(pitch.width / 2 - Math.min(pitch.width * 0.012, 0.8)));
});

test('only one ball can exist and placing it again records a new keyframe', async () => {
  const { createEmptyScenario, placeBallAt } = await loadTactics();
  const empty = createEmptyScenario('11');
  const first = placeBallAt(empty, { x: -10, y: 0 }, 0);
  const second = placeBallAt(first.scenario, { x: 12, y: 4 }, 3);

  assert.equal(second.scenario.actors.filter((actor) => actor.kind === 'ball').length, 1);
  assert.equal(second.scenario.actors[0].waypoints.length, 2);
  assert.deepEqual(
    second.scenario.actors[0].waypoints.map((waypoint) => waypoint.t),
    [0, 3],
  );
});

test('normalizing imported data rejects bad modes and strips duplicate balls', async () => {
  const { normalizeTacticScenario } = await loadTactics();
  assert.throws(() => normalizeTacticScenario({ mode: 'seven-a-side' }), /mode/);

  const normalized = normalizeTacticScenario({
    mode: 'futsal',
    title: '  导入场景  ',
    duration: 5,
    actors: [
      { id: 'ball-one', kind: 'ball', team: 'ball', number: 0, waypoints: [{ t: 1, x: 0, y: 0 }] },
      { id: 'ball-two', kind: 'ball', team: 'ball', number: 0, waypoints: [{ t: 2, x: 1, y: 1 }] },
      { id: 'player-one', kind: 'player', team: 'attack', number: 9, waypoints: [{ t: 1, x: -999, y: 3 }] },
    ],
  });

  assert.equal(normalized.title, '导入场景');
  assert.equal(normalized.mode, 'futsal');
  assert.equal(normalized.actors.filter((actor) => actor.kind === 'ball').length, 1);
  assert.equal(normalized.actors.length, 2);
  assert.ok(normalized.actors[1].waypoints[0].x >= -20);
});

test('switching format rescales actor positions into the new pitch bounds', async () => {
  const { createSampleScenario, rescaleScenario, TACTIC_PITCHES } = await loadTactics();
  const source = createSampleScenario('11');
  const resized = rescaleScenario(source, 'futsal');
  const pitch = TACTIC_PITCHES.futsal;

  assert.equal(resized.mode, 'futsal');
  assert.equal(resized.actors.length, source.actors.length);
  for (const actor of resized.actors) {
    for (const waypoint of actor.waypoints) {
      assert.ok(waypoint.x >= -pitch.length / 2 && waypoint.x <= pitch.length / 2);
      assert.ok(waypoint.y >= -pitch.width / 2 && waypoint.y <= pitch.width / 2);
    }
  }
});

test('shortening the duration clamps all keyframe times', async () => {
  const { createSampleScenario, setScenarioDuration } = await loadTactics();
  const shortened = setScenarioDuration(createSampleScenario('11'), 4);

  assert.equal(shortened.duration, 4);
  for (const actor of shortened.actors) {
    for (const waypoint of actor.waypoints) assert.ok(waypoint.t <= 4);
  }
});

test('moving a waypoint changes only its position and preserves its time', async () => {
  const { moveWaypoint } = await loadTactics();
  const actor = {
    id: 'player-123456',
    kind: 'player',
    team: 'attack',
    number: 9,
    waypoints: [
      { t: 0, x: 0, y: 0 },
      { t: 3, x: 12, y: -4 },
      { t: 6, x: 24, y: 8 },
    ],
  };
  const moved = moveWaypoint(actor, 3, { x: -18, y: 15 }, '11');

  assert.deepEqual(moved.waypoints, [
    { t: 0, x: 0, y: 0 },
    { t: 3, x: -18, y: 15 },
    { t: 6, x: 24, y: 8 },
  ]);
});

test('moving a waypoint clamps it to the pitch and ignores an unknown time', async () => {
  const { moveWaypoint, TACTIC_PITCHES } = await loadTactics();
  const pitch = TACTIC_PITCHES.futsal;
  const actor = {
    id: 'player-123456',
    kind: 'player',
    team: 'defense',
    number: 4,
    waypoints: [{ t: 2, x: 0, y: 0 }],
  };
  const moved = moveWaypoint(actor, 2, { x: 999, y: -999 }, 'futsal');
  const unchanged = moveWaypoint(moved, 5, { x: 1, y: 1 }, 'futsal');

  assert.equal(moved.waypoints[0].t, 2);
  assert.equal(moved.waypoints[0].x, pitch.length / 2 - Math.min(pitch.length * 0.012, 0.8));
  assert.equal(moved.waypoints[0].y, -(pitch.width / 2 - Math.min(pitch.width * 0.012, 0.8)));
  assert.equal(unchanged, moved);
});

test('the 3D canvas exposes draggable waypoint handles and waypoint updates', () => {
  const canvasSource = readFileSync(path.join(root, 'src', 'components', 'TacticsCanvas.tsx'), 'utf8');
  const appSource = readFileSync(path.join(root, 'src', 'components', 'TacticsApp.tsx'), 'utf8');

  assert.match(canvasSource, /userData\.waypointHandle = true/);
  assert.match(canvasSource, /userData\.waypointTime = waypoint\.t/);
  assert.match(canvasSource, /pickWaypoint/);
  assert.match(canvasSource, /onMoveWaypoint\(drag\.actorId, drag\.time, point\)/);
  assert.match(appSource, /const handleMoveWaypoint/);
  assert.match(appSource, /onMoveWaypoint=\{handleMoveWaypoint\}/);
  assert.match(appSource, /handleJumpToWaypoint/);
});

test('the 3D player model is built as a humanoid figure rather than a cylinder marker', async () => {
  const source = readFileSync(path.join(root, 'src', 'components', 'TacticsCanvas.tsx'), 'utf8');

  assert.match(source, /function createPlayerToken/);
  assert.match(source, /CapsuleGeometry\(scale \* 0\.12/);
  assert.match(source, /CapsuleGeometry\(scale \* 0\.245/);
  assert.match(source, /SphereGeometry\(scale \* 0\.225/);
  assert.match(source, /TorusGeometry\(scale \* 0\.115/);
  assert.doesNotMatch(source, /CylinderGeometry\(scale, scale \* 1\.08/);
});

test('goal and ball dimensions follow IFAB 2026/27 and FIFA Futsal 2026-27 specifications', async () => {
  const { TACTIC_PITCHES } = await loadTactics();
  const eleven = TACTIC_PITCHES['11'];
  const futsal = TACTIC_PITCHES.futsal;

  assert.equal(eleven.goalWidth, 7.32);
  assert.equal(eleven.goalHeight, 2.44);
  assert.ok(eleven.goalPostSize <= 0.12 && eleven.goalPostSize > 0);
  assert.ok(eleven.goalNetTopDepth >= 0.8); // FIFA 认证测试手册现行值为 ≥0.8m，高于 0.5m 底线
  assert.equal(eleven.goalDepth, 1.5);
  assert.deepEqual([eleven.ballCircumferenceMinCm, eleven.ballCircumferenceMaxCm], [68, 70]);

  assert.equal(futsal.goalWidth, 3);
  assert.equal(futsal.goalHeight, 2);
  assert.equal(futsal.goalPostSize, 0.08);
  assert.equal(futsal.goalNetTopDepth, 0.8);
  assert.equal(futsal.goalDepth, 1);
  assert.deepEqual([futsal.ballCircumferenceMinCm, futsal.ballCircumferenceMaxCm], [62, 64]);

  assert.ok(Math.abs(eleven.ballOfficialRadiusM - 0.69 / (2 * Math.PI)) < 1e-9);
  assert.ok(Math.abs(futsal.ballOfficialRadiusM - 0.63 / (2 * Math.PI)) < 1e-9);
  assert.equal(eleven.ballVisualRadius, eleven.ballOfficialRadiusM, '十一人制球渲染半径必须等于真实官方半径，不做整体放大');
  assert.equal(futsal.ballVisualRadius, futsal.ballOfficialRadiusM, '五人制球渲染半径必须等于真实官方半径');
  assert.ok(Math.abs(eleven.ballVisualRadius - 0.11) < 0.005 && eleven.ballVisualRadius > 0.1, '十一人制球半径约 0.11m');
  assert.ok(Math.abs(futsal.ballVisualRadius - 0.1) < 0.005 && futsal.ballVisualRadius < eleven.ballVisualRadius, '五人制球半径约 0.10m 且略小于十一人制');
});

test('goalkeeper role is backward compatible, normalized and preserved across JSON and mode switches', async () => {
  const {
    createSampleScenario,
    normalizeTacticScenario,
    serializeTacticScenario,
    parseTacticScenarioJson,
    addPlayerAt,
    setActorGoalkeeper,
    rescaleScenario,
  } = await loadTactics();

  for (const mode of ['11', 'futsal']) {
    const sample = createSampleScenario(mode);
    const gks = sample.actors.filter((actor) => actor.isGoalkeeper);
    assert.equal(gks.length, 1);
    assert.equal(gks[0].number, 1);
    assert.equal(gks[0].team, 'defense');
  }

  const legacy = normalizeTacticScenario({
    mode: '11',
    duration: 8,
    actors: [
      { id: 'legacy-p1', kind: 'player', team: 'attack', number: 9, waypoints: [{ t: 0, x: 0, y: 0 }] },
      { id: 'legacy-gk', kind: 'player', team: 'defense', number: 1, isGoalkeeper: true, waypoints: [{ t: 0, x: 40, y: 0 }] },
      { id: 'legacy-ball', kind: 'ball', team: 'ball', number: 0, isGoalkeeper: true, waypoints: [{ t: 0, x: 0, y: 0 }] },
      { id: 'string-gk', kind: 'player', team: 'attack', number: 7, isGoalkeeper: 'true', waypoints: [{ t: 0, x: 2, y: 1 }] },
    ],
  });
  assert.equal(legacy.actors[0].isGoalkeeper, false, '旧数据缺省非守门员');
  assert.equal(legacy.actors[1].isGoalkeeper, true);
  assert.equal(legacy.actors[2].isGoalkeeper, false, '足球不能成为守门员');
  assert.equal(legacy.actors[3].isGoalkeeper, false, '非布尔 true 不应误判');

  const roundTrip = parseTacticScenarioJson(serializeTacticScenario(legacy));
  assert.equal(roundTrip.actors[1].isGoalkeeper, true);
  const toggled = setActorGoalkeeper(roundTrip, 'legacy-p1', true);
  const target = toggled.actors.find((actor) => actor.id === 'legacy-p1');
  assert.equal(target.isGoalkeeper, true);
  assert.equal(target.number, 9);
  assert.equal(target.team, 'attack');
  assert.equal(toggled.actors[1].isGoalkeeper, true, '切换其他球员不影响已有守门员');

  const added = addPlayerAt(toggled, 'defense', { x: -30, y: 4 }, 1, true);
  assert.equal(added.actor.isGoalkeeper, true);
  assert.equal(added.actor.team, 'defense');
  const scaled = rescaleScenario(added.scenario, 'futsal');
  assert.equal(scaled.actors.find((actor) => actor.id === added.actor.id).isGoalkeeper, true);
});

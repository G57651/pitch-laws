import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadModules() {
  const result = await build({
    stdin: {
      contents: `
        export * from './src/lib/tactics.ts';
        export * as actionMotion from './src/lib/action-motion.ts';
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
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

const tac = await loadModules();
const { actionMotion } = tac;

function baseScenarioWithPlayers() {
  let s = tac.createEmptyScenario('11');
  const a = tac.addPlayerAt(s, 'attack', { x: -8, y: 0 }, 0, false);
  s = a.scenario;
  const p1 = a.actor;
  const b = tac.addPlayerAt(s, 'defense', { x: 6, y: 0 }, 0, false);
  s = b.scenario;
  const p2 = b.actor;
  const g = tac.addPlayerAt(s, 'defense', { x: 18, y: 2 }, 0, true);
  s = g.scenario;
  const gk = g.actor;
  const opp = tac.addPlayerAt(s, 'defense', { x: -7.5, y: 3.6 }, 0, false);
  s = opp.scenario;
  const oppOutfield = opp.actor;
  const ball = tac.placeBallAt(s, { x: -8, y: 0 }, 0).actor;
  s = { ...s, duration: 12 };
  return { s, p1, p2, gk, oppOutfield, ball };
}

const validSlide = (actorId, overrides = {}) => ({
  id: 'cue-test-slide',
  kind: 'slide-tackle',
  actorId,
  foot: 'right',
  startTime: 1,
  contactTime: 2,
  endTime: 3.4,
  ...overrides,
});

test('legacy scenarios without action or flight fields normalize to no actions and ground rolling', () => {
  const legacy = tac.normalizeTacticScenario({
    mode: '11',
    duration: 8,
    actors: [
      { id: 'legacy-p-1', kind: 'player', team: 'attack', number: 9, waypoints: [{ t: 0, x: 0, y: 0 }, { t: 4, x: 5, y: 0 }] },
      { id: 'legacy-ball-1', kind: 'ball', team: 'ball', number: 0, waypoints: [{ t: 0, x: 0, y: 0 }, { t: 4, x: 8, y: 0 }] },
    ],
  });
  assert.equal(legacy.schemaVersion, 1);
  assert.equal(legacy.actionCues, undefined);
  assert.ok(legacy.actors[1].waypoints.every((w) => !w.flight && w.height === undefined && w.arcHeight === undefined));
  assert.equal(tac.ballHeightSafe?.(legacy.actors[1].waypoints[0]) ?? tac.waypointHeight(legacy.actors[1].waypoints[0]), 0);
});

test('valid cues add, replace, delete and round-trip through JSON export/import and strict normalization', () => {
  const { s, p1 } = baseScenarioWithPlayers();
  const added = tac.upsertActionCue(s, validSlide(p1.id, { foot: 'left' }));
  assert.equal(added.error, null);
  assert.equal(added.scenario.actionCues.length, 1);
  assert.equal(added.scenario.actionCues[0].foot, 'left');

  const edited = tac.upsertActionCue(added.scenario, validSlide(p1.id, { contactTime: 2.2, endTime: 3.6 }), added.scenario.actionCues[0].id);
  assert.equal(edited.error, null);
  assert.equal(edited.scenario.actionCues.length, 1);
  assert.equal(edited.scenario.actionCues[0].contactTime, 2.2);

  const json = tac.serializeTacticScenario(edited.scenario);
  const imported = tac.parseTacticScenarioJson(json);
  assert.deepEqual(imported.actionCues, edited.scenario.actionCues);

  const removed = tac.removeActionCue(imported, imported.actionCues[0].id);
  assert.equal(removed.actionCues, undefined);
  assert.deepEqual(JSON.parse(tac.serializeTacticScenario(removed)).actionCues, undefined);
});

test('role constraints reject non-GK dives, GK slides/headers and illegal header partners with clear errors', () => {
  const { s, p1, gk, oppOutfield } = baseScenarioWithPlayers();
  const cases = [
    { cue: { id: 'c-role-1', kind: 'goalkeeper-dive', actorId: p1.id, startTime: 1, contactTime: 2, endTime: 3.2, side: 'left', heightLevel: 'high' }, re: /守门员扑救/ },
    { cue: { id: 'c-role-2', kind: 'slide-tackle', actorId: gk.id, startTime: 1, contactTime: 2, endTime: 3.2, foot: 'left' }, re: /非守门员场上球员/ },
    { cue: { id: 'c-role-3', kind: 'header-contest', actorId: gk.id, startTime: 1, contactTime: 2, endTime: 3.2 }, re: /非守门员场上球员/ },
    {
      cue: { id: 'c-role-4', kind: 'header-contest', actorId: p1.id, partnerId: gk.id, headerTouchId: p1.id, startTime: 1, contactTime: 2, endTime: 3.2 },
      re: /搭档.*非守门员/,
    },
    {
      cue: { id: 'c-role-5', kind: 'header-contest', actorId: p1.id, partnerId: p1.id, headerTouchId: p1.id, startTime: 1, contactTime: 2, endTime: 3.2 },
      re: /同一名球员|站位重叠|过近/,
    },
    {
      cue: { id: 'c-role-6', kind: 'header-contest', actorId: p1.id, partnerId: 'missing-player-id', startTime: 1, contactTime: 2, endTime: 3.2 },
      re: /第二名争顶球员不存在/,
    },
  ];
  for (const { cue, re } of cases) {
    const res = tac.upsertActionCue(s, cue);
    assert.ok(res.error && re.test(res.error), `expected error matching ${re}, got ${res.error}`);
    assert.equal(res.scenario, s, 'rejected upsert must leave scenario unchanged');
  }
  assert.ok(oppOutfield);
});

test('time bounds, strict contact ordering, duration limits and per-participant time overlap are blocked', () => {
  const { s, p1, oppOutfield } = baseScenarioWithPlayers();
  const badTimes = [
    validSlide(p1.id, { startTime: -0.5, contactTime: 0.5, endTime: 2 }),
    validSlide(p1.id, { startTime: 10.5, contactTime: 11.2, endTime: 12.5 }),
    validSlide(p1.id, { startTime: 2, contactTime: 2, endTime: 3 }),
    validSlide(p1.id, { startTime: 1, contactTime: 3, endTime: 2.5 }),
    validSlide(p1.id, { startTime: 1, contactTime: 1.2, endTime: 1.4 }),
  ];
  for (const cue of badTimes) {
    const res = tac.upsertActionCue(s, cue);
    assert.ok(res.error, `expected time rejection for ${JSON.stringify(cue)}`);
  }

  const c1 = tac.upsertActionCue(s, validSlide(p1.id, { id: 'cue-overlap-a', startTime: 1, contactTime: 2, endTime: 3.5 })).scenario;
  const overlap = tac.upsertActionCue(c1, validSlide(p1.id, { id: 'cue-overlap-b', startTime: 2.5, contactTime: 3.2, endTime: 4.6 }));
  assert.ok(overlap.error && /重叠/.test(overlap.error));

  const touchingBoundary = tac.upsertActionCue(c1, validSlide(p1.id, { id: 'cue-overlap-c', startTime: 3.5, contactTime: 4.5, endTime: 5.5 }));
  assert.equal(touchingBoundary.error, null, 'back-to-back intervals without overlap are allowed');

  // Partner occupies participant time too: opponent cannot execute another action while contesting header.
  const header = tac.upsertActionCue(s, {
    id: 'cue-hp-1',
    kind: 'header-contest',
    actorId: p1.id,
    partnerId: oppOutfield.id,
    headerTouchId: oppOutfield.id,
    startTime: 5,
    contactTime: 6,
    endTime: 7.5,
  });
  assert.equal(header.error, null, header.error);
  const partnerClash = tac.upsertActionCue(header.scenario, validSlide(oppOutfield.id, { id: 'cue-hp-2', startTime: 6.2, contactTime: 7, endTime: 8.5 }));
  assert.ok(partnerClash.error && /重叠/.test(partnerClash.error));
});

test('strict JSON import rejects invalid cues while default normalization drops invalid cues and keeps valid ones', () => {
  const { s, p1, gk } = baseScenarioWithPlayers();
  const good = validSlide(p1.id, { id: 'cue-valid-one' });
  const badRole = { id: 'cue-bad-gk-role', kind: 'slide-tackle', actorId: gk.id, foot: 'left', startTime: 5, contactTime: 6, endTime: 7.5 };
  const mixed = { ...s, actionCues: [good, badRole] };

  assert.throws(() => tac.parseTacticScenarioJson(JSON.stringify(mixed)), /非守门员场上球员/);
  assert.throws(
    () => tac.parseTacticScenarioJson(JSON.stringify({ ...s, actionCues: [validSlide(p1.id, { endTime: 99 })] })),
    /总时长/,
  );

  const lenient = tac.normalizeTacticScenario(mixed);
  assert.equal(lenient.actionCues.length, 1);
  assert.equal(lenient.actionCues[0].id, good.id);

  // Backend cloud function uses strict mode so API returns HTTP 400 message rather than silently saving illegal cues.
  const apiSource = readFileSync(path.join(root, 'functions/api/[[path]].ts'), 'utf8');
  assert.match(apiSource, /normalizeTacticScenario\(raw, \{ strictActionCues: true \}\)/);
});

test('double header contest validates minimum lateral separation to avoid full body overlap', () => {
  let s = tac.createEmptyScenario('11');
  const firstA = tac.addPlayerAt(s, 'attack', { x: 0, y: 0 }, 0, false);
  const a = firstA.actor;
  s = firstA.scenario;
  // add opponent at exact same spot
  const addedB = tac.addPlayerAt(s, 'defense', { x: 0, y: 0 }, 0, false);
  s = addedB.scenario;
  const b = addedB.actor;
  const cue = { id: 'cue-sep-01', kind: 'header-contest', actorId: a.id, partnerId: b.id, headerTouchId: a.id, startTime: 1, contactTime: 2, endTime: 3.4 };
  const res = tac.upsertActionCue(s, cue);
  assert.ok(res.error && /重叠|过近/.test(res.error));

  // Spread opponent trajectory then succeeds.
  const spread = {
    ...s,
    actors: s.actors.map((it) => (it.id === b.id ? { ...it, waypoints: [{ t: 0, x: 0, y: 4 }] } : it)),
  };
  const res2 = tac.upsertActionCue(spread, cue);
  assert.equal(res2.error, null);
});

test('role toggle, actor removal and duration change keep scenario serializable under strict rules', () => {
  const { s, gk } = baseScenarioWithPlayers();
  const dive = tac.upsertActionCue(s, { id: 'cue-gk-clean', kind: 'goalkeeper-dive', actorId: gk.id, side: 'right', heightLevel: 'high', startTime: 1, contactTime: 2, endTime: 3.5 }).scenario;
  assert.equal(dive.actionCues.length, 1);
  const toggledOff = tac.setActorGoalkeeper(dive, gk.id, false);
  assert.equal(toggledOff.actionCues, undefined);
  assert.doesNotThrow(() => tac.serializeTacticScenario(toggledOff));

  const restored = tac.setActorGoalkeeper(dive, gk.id, true);
  const deletedActor = tac.removeActor(restored, gk.id);
  assert.equal(deletedActor.actionCues, undefined);

  const short = tac.setScenarioDuration(restored, 2);
  assert.doesNotThrow(() => tac.serializeTacticScenario(short));
});

test('ball segment flight, arc height and keyframe height survive upsert/move/remove and JSON round-trip', () => {
  let s = tac.createEmptyScenario('11');
  s = tac.placeBallAt(s, { x: -10, y: 0 }, 0).scenario;
  s = tac.placeBallAt(s, { x: 10, y: 0 }, 4).scenario;
  s = tac.placeBallAt(s, { x: 20, y: 3 }, 8).scenario;
  const ball = s.actors.find((a) => a.kind === 'ball');

  s = tac.setBallSegmentFlight(s, ball.id, 0, true, 6);
  const b1 = s.actors.find((a) => a.kind === 'ball');
  assert.equal(b1.waypoints[0].flight, true);
  assert.equal(b1.waypoints[0].arcHeight, 6);
  assert.equal(b1.waypoints[1].flight, undefined, 'second segment defaults to ground roll');

  s = tac.setBallWaypointHeight(s, ball.id, 4, 1.5);
  let b2 = s.actors.find((a) => a.kind === 'ball');
  assert.equal(tac.waypointHeight(b2.waypoints[1]), 1.5);

  // Upsert at same time updates position without dropping flight or height fields.
  s = tac.updateActorAtTime(s, ball.id, { x: 12, y: 1 }, 0);
  b2 = s.actors.find((a) => a.kind === 'ball');
  assert.equal(b2.waypoints[0].flight, true);
  assert.equal(b2.waypoints[0].arcHeight, 6);

  // Raising endpoint above arc height raises arc so flight stays curved.
  s = tac.setBallWaypointHeight(s, ball.id, 0, 6.5);
  b2 = s.actors.find((a) => a.kind === 'ball');
  assert.ok(b2.waypoints[0].arcHeight >= 6.7 - 1e-6, `arcHeight adjusted: ${b2.waypoints[0].arcHeight}`);

  const rt = tac.parseTacticScenarioJson(tac.serializeTacticScenario(s));
  const rtBall = rt.actors.find((a) => a.kind === 'ball');
  assert.equal(rtBall.waypoints[0].flight, true);
  assert.equal(rtBall.waypoints[0].arcHeight, b2.waypoints[0].arcHeight);
  assert.equal(rtBall.waypoints[1].height, 1.5);

  // Elevated endpoints forbid switching back to ground roll until both heights are zeroed.
  const refusedGround = tac.setBallSegmentFlight(rt, rtBall.id, 0, false);
  assert.equal(refusedGround, rt, 'ground roll refused on non-zero endpoint heights');
  assert.ok(tac.ballGroundRollBlockReason(rt, rtBall.id, 0));
  let zeroed = tac.setBallWaypointHeight(rt, rtBall.id, 0, 0);
  zeroed = tac.setBallWaypointHeight(zeroed, rtBall.id, 4, 0);
  const groundAgain = tac.setBallSegmentFlight(zeroed, zeroed.actors.find((a) => a.kind === 'ball').id, 0, false);
  const gBall = groundAgain.actors.find((a) => a.kind === 'ball');
  assert.equal(gBall.waypoints[0].flight, undefined);
  assert.equal(gBall.waypoints[0].arcHeight, undefined);
  assert.equal(tac.ballGroundRollBlockReason(groundAgain, gBall.id, 0), null);
});

test('action playback local-time mapping hits contact anchor at exact contactTime with zero boundary weight', () => {
  const cue = validSlide('player-123', { startTime: 1.3, contactTime: 2.9, endTime: 4.7, foot: 'left' });
  const info = actionMotion.ACTION_CLIP_INFO.Slide_Left;
  const sContact = actionMotion.actionPlaybackForParticipant(cue, cue.actorId, cue.contactTime);
  assert.ok(Math.abs(sContact.clipTime - info.contactU * info.duration) < 1e-9);
  assert.equal(sContact.weight, 1);
  assert.equal(actionMotion.actionPlaybackForParticipant(cue, cue.actorId, cue.startTime).weight, 0);
  assert.equal(actionMotion.actionPlaybackForParticipant(cue, cue.actorId, cue.endTime).weight, 0);
  assert.equal(actionMotion.actionPlaybackForParticipant(cue, cue.actorId, cue.startTime).clipTime, 0);
  assert.ok(Math.abs(actionMotion.actionPlaybackForParticipant(cue, cue.actorId, cue.endTime).clipTime - info.duration) < 1e-9);

  // Non-toucher uses its own Header_Contest_Alt clip and samples an earlier guard-phase anchor so peaks do not clone.
  const hCue = {
    id: 'cue-h-touch', kind: 'header-contest', actorId: 'p-main-1', partnerId: 'p-partner-1', headerTouchId: 'p-partner-1',
    startTime: 1, contactTime: 2.5, endTime: 4.5,
  };
  const mainAtContact = actionMotion.actionPlaybackForParticipant(hCue, 'p-main-1', 2.5);
  const touchAtContact = actionMotion.actionPlaybackForParticipant(hCue, 'p-partner-1', 2.5);
  assert.equal(touchAtContact.isHeaderToucher, true);
  assert.equal(mainAtContact.isHeaderToucher, false);
  assert.equal(mainAtContact.clipName, 'Header_Contest_Alt');
  assert.equal(touchAtContact.clipName, 'Header_Jump');
  assert.ok(Math.abs(mainAtContact.clipTime - touchAtContact.clipTime) > 0.05, 'toucher and contestant play distinct clips/phases');

  const first = actionMotion.actionPlaybackForParticipant(cue, cue.actorId, 2.2);
  actionMotion.actionPlaybackForParticipant(cue, cue.actorId, 4.1);
  actionMotion.actionPlaybackForParticipant(cue, cue.actorId, 1.4);
  assert.deepEqual(actionMotion.actionPlaybackForParticipant(cue, cue.actorId, 2.2), first);
});

test('built-in action demo scenario covers required cues, ground-to-ground flight and clean persistence round-trip', () => {
  for (const mode of ['11', 'futsal']) {
    const demo = tac.createActionDemoScenario(mode);
    assert.doesNotThrow(() => tac.normalizeTacticScenario(demo, { strictActionCues: true }));
    const slides = demo.actionCues.filter((c) => c.kind === 'slide-tackle');
    const headers = demo.actionCues.filter((c) => c.kind === 'header-contest');
    const dives = demo.actionCues.filter((c) => c.kind === 'goalkeeper-dive');
    assert.equal(slides.length, 1);
    assert.equal(headers.length, 1);
    assert.ok(headers[0].partnerId && headers[0].headerTouchId, 'demo header contest includes partner and toucher');
    assert.ok(dives.some((c) => c.heightLevel === 'low') && dives.some((c) => c.heightLevel === 'high'), 'demo covers low and high dives');
    const levels = new Set(dives.map((c) => `${c.side}-${c.heightLevel}`));
    assert.equal(levels.size, 2, 'low and high dives use distinct directions/levels');

    const ball = demo.actors.find((a) => a.kind === 'ball');
    const groundToGround = ball.waypoints.find(
      (w, i) => w.flight && i < ball.waypoints.length - 1 && tac.waypointHeight(w) === 0 && tac.waypointHeight(ball.waypoints[i + 1]) === 0,
    );
    assert.ok(groundToGround && groundToGround.arcHeight >= 1.5, 'ground-to-ground pass has obvious arc apex');

    const json = tac.serializeTacticScenario(demo);
    assert.ok(json.length < tac.TACTIC_LIMITS.maxCloudDataLength, 'cloud payload stays well below size limit');
    const imported = tac.parseTacticScenarioJson(json);
    assert.deepEqual(imported.actionCues, demo.actionCues);
    assert.deepEqual(imported.actors.find((a) => a.kind === 'ball').waypoints, ball.waypoints);
  }
});

test('UI integrates cue editing, ball segment flight controls and timeline markers without layout rewrite', () => {
  const app = readFileSync(path.join(root, 'src/components/TacticsApp.tsx'), 'utf8');
  const canvas = readFileSync(path.join(root, 'src/components/TacticsCanvas.tsx'), 'utf8');
  for (const token of [
    'upsertActionCue', 'removeActionCue', 'setBallSegmentFlight', 'setBallWaypointHeight',
    'createActionDemoScenario', '动作与空传演示', '动作时间标记', '双人争顶搭档',
  ]) {
    assert.ok(app.includes(token), `TacticsApp missing ${token}`);
  }
  assert.ok(canvas.includes('scenario.actionCues'), 'canvas passes actionCues to animation update');
  assert.ok(canvas.includes('ballFlightArcPreviewPoints'), 'canvas draws 3D flight arc preview');
});

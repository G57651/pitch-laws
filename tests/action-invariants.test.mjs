import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadModel() {
  const result = await build({
    stdin: {
      contents: `
        export * from './src/lib/tactics.ts';
        export * as ballMotion from './src/lib/ball-motion.ts';
        export { createCloudTactic, updateCloudTactic } from './src/lib/tactics-backend.ts';
      `,
      resolveDir: root,
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    define: {
      'import.meta.env': 'globalThis.__TEST_IMPORT_META_ENV__',
    },
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

function makeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(k); },
    get size() { return map.size; },
    dump: () => Object.fromEntries(map),
  };
}

globalThis.__TEST_IMPORT_META_ENV__ = { PUBLIC_BACKEND_MODE: 'demo', PUBLIC_SUPABASE_URL: '', PUBLIC_SUPABASE_ANON_KEY: '', PUBLIC_API_BASE: '/api', PROD: false, DEV: false };
globalThis.window = { localStorage: makeStorage() };
globalThis.localStorage = globalThis.window.localStorage;
const m = await loadModel();

function scenarioWithCues() {
  const demo = m.createActionDemoScenario('11'); // 6 actors, cues overlapping (slide 1-3.6, header 1.8-4.6, etc.)
  return demo;
}

test('strict import rejects string/null/plain-object/number/boolean actionCues with Chinese error; lenient tolerates', async () => {
  const base = m.createEmptyScenario('11');
  const originalJson = JSON.stringify(base);
  for (const bad of ['not-array', null, { kind: 'slide-tackle' }, 42, true]) {
    assert.throws(
      () => m.normalizeTacticScenario({ ...base, actionCues: bad }, { strictActionCues: true }),
      /actionCues 必须是数组/,
    );
    assert.throws(
      () => m.parseTacticScenarioJson(JSON.stringify({ ...base, actionCues: bad })),
      /actionCues 必须是数组/,
    );
    // 宽松规范化保留向后兼容，不抛错并默认无动作。
    const lenient = m.normalizeTacticScenario({ ...base, actionCues: bad });
    assert.equal(lenient.actionCues, undefined);
    // 严格云端保存也拒绝且绝不写入存储。
    await assert.rejects(() => m.createCloudTactic({ ...base, actionCues: bad }, 'strict-user'), /actionCues 必须是数组/);
  }
  assert.equal(JSON.stringify(base), originalJson, 'failed strict calls leave original input untouched');
  assert.equal(window.localStorage.getItem('pitchlaws:tactics:cloud-demo:strict-user'), null, 'rejected cloud save never writes draft');
});

test('strict cloud create/update round-trip preserves valid cues and never silently drops invalid ones', async () => {
  const s = m.createActionDemoScenario('11');
  const saved = await m.createCloudTactic(s, 'cloud-roundtrip-u');
  assert.equal(saved.actionCues.length, s.actionCues.length);
  const storedRaw = window.localStorage.getItem('pitchlaws:tactics:cloud-demo:cloud-roundtrip-u');
  assert.ok(storedRaw && storedRaw.length > 0);
  // Try updating with illegal partner on GK dive: rejected with Chinese error, stored list unchanged.
  const badUpdate = {
    ...saved,
    actionCues: [{ ...s.actionCues[0], kind: 'slide-tackle', actorId: s.actionCues[2].actorId, foot: 'right' }],
  };
  await assert.rejects(() => m.updateCloudTactic(saved.id, badUpdate, 'cloud-roundtrip-u'), /非守门员场上球员/);
  assert.equal(window.localStorage.getItem('pitchlaws:tactics:cloud-demo:cloud-roundtrip-u'), storedRaw, 'failed cloud update leaves stored data intact');
});

test('duration shrink and partner/actor deletion previews are pure and report counts and Chinese kinds before confirmation', () => {
  const s = scenarioWithCues();
  const before = JSON.stringify(s);
  // Shrink to 2.5s: all 4 cues exceed new duration (slide/header extend past 2.5, dives start after) -> preview all 4 with 3 kinds.
  const preview = m.previewDurationChangeCues(s, 2.5);
  assert.equal(preview.nextDuration, 2.5);
  assert.equal(preview.count, 4);
  assert.ok(preview.summary.includes('铲球') && preview.summary.includes('争顶') && preview.summary.includes('扑救'), `summary lists kinds: ${preview.summary}`);
  // Partial shrink to 4.7s keeps slide (ends 3.6) and header (ends 4.6), removes only the 2 dives -> count=2 and summary only 扑救.
  const partial = m.previewDurationChangeCues(s, 4.7);
  assert.equal(partial.count, 2);
  assert.ok(partial.summary.includes('扑救') && !partial.summary.includes('铲球'), `partial summary accurate: ${partial.summary}`);
  assert.equal(JSON.stringify(s), before, 'duration preview does not mutate scenario');
  // Simulated cancel: do not run setScenarioDuration -> scenario & draft remain byte-identical.
  const draftStore = makeStorage();
  m.writeScenarioDraftToStorage(draftStore, m.TACTIC_DRAFT_STORAGE_KEY, s);
  // After cancel, user draft storage still equals original serialized scenario.
  assert.deepEqual(JSON.parse(draftStore.getItem(m.TACTIC_DRAFT_STORAGE_KEY)), s);
  assert.equal(JSON.stringify(s), before);

  // Confirm path executes cleanly and result is strictly serializable with zero remaining cues.
  const afterShrink = m.setScenarioDuration(s, preview.nextDuration);
  assert.equal(afterShrink.duration, 2.5);
  assert.equal(afterShrink.actionCues, undefined);
  assert.doesNotThrow(() => m.serializeTacticScenario(afterShrink));

  // Deleting header partner removes the double header contest even though partner is not actorId.
  const headerCue = s.actionCues.find((c) => c.kind === 'header-contest');
  const partnerPreview = m.previewRemoveActorCues(s, headerCue.partnerId);
  assert.equal(partnerPreview.count, 1);
  assert.match(partnerPreview.summary, /争顶/);
  const afterDelete = m.removeActor(s, headerCue.partnerId);
  assert.ok(!(afterDelete.actionCues ?? []).some((c) => c.id === headerCue.id));
  assert.equal(JSON.stringify(s), before);
});

test('mode switch candidate precheck blocks legal 11-a-side header contest that violates futsal min separation, leaving original unchanged', () => {
  let s = m.createEmptyScenario('11');
  const a = m.addPlayerAt(s, 'attack', { x: -10, y: 0 }, 0, false);
  s = a.scenario;
  const b = m.addPlayerAt(s, 'defense', { x: -10 + 1.9, y: 0 }, 0, false);
  s = b.scenario;
  const cue = {
    id: 'sep-check-cue', kind: 'header-contest', actorId: a.actor.id, partnerId: b.actor.id, headerTouchId: a.actor.id,
    startTime: 1, contactTime: 2, endTime: 3.4,
  };
  const added = m.upsertActionCue(s, cue);
  assert.equal(added.error, null, '1.90m spacing is legal in 11-a-side (min 1.84m)');
  s = added.scenario;
  const before = JSON.stringify(s);
  assert.doesNotThrow(() => m.serializeTacticScenario(s));

  const candidate = m.rescaleScenario(s, 'futsal');
  const issue = m.validateScenarioInvariants(candidate);
  assert.ok(issue && /重叠|过近/.test(issue), `futsal candidate reports pair overlap: ${issue}`);
  assert.match(issue, /米/, 'error states actual spacing and minimum in meters');
  // Original scenario untouched & still strictly serializable when switch blocked.
  assert.equal(JSON.stringify(s), before);
  assert.doesNotThrow(() => m.serializeTacticScenario(s));

  // UI switchMode handler runs precheck before setScenario.
  const appSrc = readFileSync(path.join(root, 'src/components/TacticsApp.tsx'), 'utf8');
  const switchStart = appSrc.indexOf('const switchMode = (mode:');
  const switchBody = appSrc.slice(switchStart, switchStart + 1100);
  assert.ok(switchBody.includes('validateScenarioInvariants(candidate)') && switchBody.indexOf('validateScenarioInvariants(candidate)') < switchBody.indexOf('setScenario(candidate)'));
});

test('draft save distinguishes domain invalid data from real browser storage failure and never mislabels both', () => {
  const s = scenarioWithCues();
  const normalStorage = makeStorage();
  m.writeScenarioDraftToStorage(normalStorage, m.TACTIC_DRAFT_STORAGE_KEY, s);
  assert.deepEqual(JSON.parse(normalStorage.getItem(m.TACTIC_DRAFT_STORAGE_KEY)), s);

  const quotaStorage = {
    setItem() {
      throw new DOMException('quota exceeded', 'QuotaExceededError');
    },
  };
  let quotaErr = null;
  try { m.writeScenarioDraftToStorage(quotaStorage, 'k', s); } catch (e) { quotaErr = e; }
  assert.ok(quotaErr);
  const quotaMsg = m.describeDraftSaveError(quotaErr);
  assert.match(quotaMsg, /浏览器存储写入失败/);
  assert.ok(!quotaMsg.includes('数据不满足保存约束'), 'quota failure not mislabeled as invalid action data');

  const invalidScenario = { ...s, actionCues: [{ ...s.actionCues[0], endTime: 99 }] };
  let domainErr = null;
  const memoryStorage = makeStorage();
  try { m.writeScenarioDraftToStorage(memoryStorage, 'k', invalidScenario); } catch (e) { domainErr = e; }
  assert.ok(domainErr instanceof Error);
  const domainMsg = m.describeDraftSaveError(domainErr);
  assert.match(domainMsg, /数据不满足保存约束/);
  assert.ok(!domainMsg.includes('浏览器存储写入失败'), 'domain error not mislabeled as storage quota');
  assert.equal(memoryStorage.size, 0, 'domain validation happens before storage write');

  // App source uses strict cloud save (no lenient pre-normalize) and classified draft errors.
  const appSrc = readFileSync(path.join(root, 'src/components/TacticsApp.tsx'), 'utf8');
  assert.ok(!appSrc.includes('可能是浏览器存储空间不足'), 'old blanket storage error message removed');
  assert.ok(appSrc.includes('writeScenarioDraftToStorage') && appSrc.includes('describeDraftSaveError'));
  const cloudSaveIdx = appSrc.indexOf('const handleSaveCloud');
  const cloudBlock = appSrc.slice(cloudSaveIdx, cloudSaveIdx + 1400);
  assert.ok(cloudBlock.includes('normalizeTacticScenario(scenario, { strictActionCues: true })'));
  assert.ok(!cloudBlock.includes('normalizeTacticScenario(scenario);'), 'cloud save never uses lenient pre-normalization');
});

test('last-waypoint flight invariant holds after removing final flight end, removing middle points and re-adding waypoints', () => {
  let s = m.createEmptyScenario('11');
  s = m.placeBallAt(s, { x: 0, y: 0 }, 0).scenario;
  s = m.placeBallAt(s, { x: 10, y: 0 }, 4).scenario;
  s = m.placeBallAt(s, { x: 20, y: 4 }, 8).scenario;
  s = m.setBallSegmentFlight(s, s.actors[0].id, 0, true, 4.5);
  const ballId = s.actors[0].id;

  // Remove the end waypoint (t=8) -> new last waypoint (t=4) had no flight or if had flight must be stripped.
  s = m.setBallSegmentFlight(s, ballId, 1, true, 6);
  s = {
    ...s,
    actors: s.actors.map((a) => (a.id === ballId ? m.removeWaypoint(a, 8, '11') : a)),
  };
  let ball = s.actors.find((a) => a.id === ballId);
  const lastAfterDelete = ball.waypoints[ball.waypoints.length - 1];
  assert.ok(Math.abs(lastAfterDelete.t - 4) < 1e-6);
  assert.equal(lastAfterDelete.flight, undefined);
  assert.equal(lastAfterDelete.arcHeight, undefined);
  assert.doesNotThrow(() => m.serializeTacticScenario(s));

  // Add a later waypoint at t=12 -> the segment 4->12 must default to ground roll, NOT stale flight.
  s = {
    ...s,
    actors: s.actors.map((a) => (a.id === ballId ? m.upsertWaypoint(a, 12, { x: 26, y: 4 }, '11', s.duration) : a)),
  };
  ball = s.actors.find((a) => a.id === ballId);
  assert.equal(ball.waypoints[ball.waypoints.length - 2].flight, undefined, 'no surprise auto-flight after deleting end then appending');
  assert.equal(m.waypointHeight(ball.waypoints[ball.waypoints.length - 2]), 0);
  assert.equal(m.ballMotion.ballHeightAtTime(ball, 6), 0, 'segment remains physically on grass');
  assert.doesNotThrow(() => m.serializeTacticScenario(s));

  // Remove middle waypoint merging segments: merged segment inherits from waypoint's segment params consistently & last clean.
  s = m.setBallSegmentFlight(s, ballId, 1, true, 5); // t=4 -> 12 flight
  const merged = {
    ...s,
    actors: s.actors.map((a) => (a.id === ballId ? m.removeWaypoint(a, 4, '11') : a)),
  };
  const mb = merged.actors.find((a) => a.id === ballId);
  assert.equal(mb.waypoints[mb.waypoints.length - 1].flight, undefined);
  assert.doesNotThrow(() => m.serializeTacticScenario(merged));

  // Legacy raw JSON with stray flight on last waypoint is cleaned by normalization and passes strict serialize.
  const legacy = m.normalizeTacticScenario({
    mode: '11',
    duration: 12,
    actors: [{ id: 'ball-x-1', kind: 'ball', team: 'ball', number: 0, waypoints: [{ t: 0, x: 0, y: 0 }, { t: 4, x: 4, y: 0, flight: true, arcHeight: 3 }] }],
  });
  assert.equal(legacy.actors[0].waypoints.at(-1).flight, undefined);
  assert.equal(legacy.actors[0].waypoints.at(-1).arcHeight, undefined);
});

test('ground roll segment invariant: truly on grass only; elevated endpoints auto-convert and block direct ground switch', () => {
  let s = m.createEmptyScenario('11');
  s = m.placeBallAt(s, { x: -8, y: 0 }, 0).scenario;
  s = m.placeBallAt(s, { x: 0, y: 0 }, 3).scenario;
  s = m.placeBallAt(s, { x: 8, y: 0 }, 6).scenario;
  const ballId = s.actors[0].id;

  // Both endpoint heights 0 -> ground roll works, airborne false and height 0 throughout segment.
  s = m.setBallSegmentFlight(s, ballId, 0, false);
  let ball = s.actors.find((a) => a.id === ballId);
  for (const u of [0, 0.25, 0.5, 0.75, 1]) {
    const t = 3 * u;
    assert.equal(m.ballMotion.ballHeightAtTime(ball, t), 0);
    const st = m.ballMotion.ballRollStateAt(ball, t, 0.24);
    assert.equal(st.height, 0);
    assert.equal(st.airborne, false);
  }

  // Raise endpoint at t=3 to 1.5m -> adjacent non-flight segments automatically become flight segments with arc.
  s = m.setBallWaypointHeight(s, ballId, 3, 1.5);
  ball = s.actors.find((a) => a.id === ballId);
  assert.equal(ball.waypoints[0].flight, true, 'segment 0 auto-converted to flight because endpoint raised to 1.5m');
  assert.equal(ball.waypoints[1].flight, true, 'segment 1 also touches elevated endpoint so auto-converted to flight');
  assert.equal(m.validateScenarioInvariants(s), null);
  assert.doesNotThrow(() => m.serializeTacticScenario(s));

  // Direct ground switch is refused with clear reason and does not alter scenario object.
  const reason = m.ballGroundRollBlockReason(s, ballId, 0);
  assert.ok(reason && reason.includes('0m'));
  const refused = m.setBallSegmentFlight(s, ballId, 0, false);
  assert.equal(refused, s);

  // Zero both endpoint heights -> ground switch succeeds and segment is fully on turf again.
  let zeroed = m.setBallWaypointHeight(s, ballId, 0, 0);
  zeroed = m.setBallWaypointHeight(zeroed, ballId, 3, 0);
  const ground = m.setBallSegmentFlight(zeroed, ballId, 0, false);
  ball = ground.actors.find((a) => a.id === ballId);
  assert.equal(ball.waypoints[0].flight, undefined);
  assert.equal(ball.waypoints[0].arcHeight, undefined);
  for (const t of [0, 1, 2, 2.99]) {
    assert.equal(m.ballMotion.ballHeightAtTime(ball, t), 0);
    assert.equal(m.ballMotion.ballRollStateAt(ball, t, 0.24).airborne, false);
  }
});

test('action marker lane layout separates overlapping intervals and provides non-overlapping touch targets on mobile widths', () => {
  const cues = [
    { id: 'c1', kind: 'slide-tackle', actorId: 'p1', foot: 'right', startTime: 1, contactTime: 2, endTime: 3.8 },
    { id: 'c2', kind: 'header-contest', actorId: 'p2', partnerId: 'p3', startTime: 2, contactTime: 3, endTime: 4.6 },
    { id: 'c3', kind: 'slide-tackle', actorId: 'p4', foot: 'left', startTime: 1.2, contactTime: 1.6, endTime: 2.2 },
  ];
  for (const trackWidth of [300, 358, 720]) {
    const layout = m.computeActionMarkerLayout(cues, 12, trackWidth);
    assert.ok(layout.laneCount >= 2, `overlapping intervals split into multiple lanes (got ${layout.laneCount})`);
    const items = layout.items;
    for (const it of items) {
      assert.ok(it.widthPx >= (trackWidth < 480 ? 72 : 60), `minimum touch width respected: ${it.widthPx}`);
      assert.ok(it.heightPx >= (trackWidth < 480 ? 32 : 26), `minimum touch height respected: ${it.heightPx}`);
      assert.ok(it.leftPx >= 0 && it.leftPx + it.widthPx <= trackWidth + 0.01, 'marker stays inside track bounds');
    }
    // No two rendered rectangles overlap on screen at all.
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const a = items[i], b = items[j];
        const overlapX = a.leftPx < b.leftPx + b.widthPx && b.leftPx < a.leftPx + a.widthPx;
        const overlapY = a.topPx < b.topPx + b.heightPx && b.topPx < a.topPx + a.heightPx;
        assert.ok(!(overlapX && overlapY), `markers ${a.cue.id} and ${b.cue.id} must not overlap at width ${trackWidth}`);
      }
    }
  }
});

test('all state setters leave scenario serializable under strict rules and preserve fixed jersey rules (no sleeve fields)', () => {
  for (const mode of ['11', 'futsal']) {
    let s = m.createActionDemoScenario(mode);
    assert.equal(m.validateScenarioInvariants(s), null);
    const ids = s.actors.filter((a) => a.kind === 'player').map((a) => a.id);
    const ballId = s.actors.find((a) => a.kind === 'ball').id;
    const ops = [
      (sc) => m.upsertWaypoint(sc.actors.find((a) => a.id === ballId), 11.5, { x: 5, y: 2 }, mode, sc.duration) && ({
        ...sc,
        actors: sc.actors.map((a) => (a.id === ballId ? m.upsertWaypoint(a, 11.5, { x: 5, y: 2 }, mode, sc.duration) : a)),
      }),
      (sc) => ({ ...sc, actors: sc.actors.map((a) => (a.id === ballId ? m.moveWaypoint(a, 11.5, { x: 7, y: 3 }, mode) : a)) }),
      (sc) => m.setBallWaypointHeight(sc, ballId, 5.0, 2.5),
      (sc) => m.setScenarioDuration(sc, 11.5),
    ];
    for (const op of ops) {
      const next = op(s);
      assert.equal(m.validateScenarioInvariants(next), null);
      assert.doesNotThrow(() => m.serializeTacticScenario(next));
      void ids;
    }
  }
  const tacticsSrc = readFileSync(path.join(root, 'src/lib/tactics.ts'), 'utf8');
  assert.doesNotMatch(tacticsSrc, /shirtLong|sleeveLength|sleeveSwitch/);
});

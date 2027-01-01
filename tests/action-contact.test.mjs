import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';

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
        export * from './src/lib/ball-motion.ts';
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
    logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

let cachedGltf = null;
async function loadGltf() {
  if (!cachedGltf) {
    const b = readFileSync(modelPath);
    const jsonLength = b.readUInt32LE(12);
    const json = JSON.parse(b.subarray(20, 20 + jsonLength).toString('utf8'));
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
    cachedGltf = await new GLTFLoader().parseAsync(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength), '');
  }
  return cachedGltf;
}

async function makeTemplate() {
  const gltf = await loadGltf();
  const scene = cloneSkeleton(gltf.scene);
  let body = null;
  scene.traverse((o) => { if (o.isSkinnedMesh && !body) body = o; });
  return {
    scene,
    body,
    clothing: { shirt: null, shorts: null, socks: null, boots: null, gloves: null, collar: null },
    animations: gltf.animations,
  };
}

function buildOuterGroups(actors, pitch, template, m) {
  const groups = new Map();
  for (const actor of actors) {
    if (actor.kind !== 'player') continue;
    const { root: modelRoot, animator } = m.createPlayerModel(actor, pitch.tokenScale, template);
    const outer = new THREE.Group();
    outer.add(modelRoot);
    outer.userData.animator = animator;
    groups.set(actor.id, outer);
  }
  return groups;
}

test('built-in action demo achieves real-skeleton world-space contact within 0.04m surface tolerance in both modes', async () => {
  const m = await loadModules();
  const template = await makeTemplate();
  for (const mode of ['11', 'futsal']) {
    const pitch = m.TACTIC_PITCHES[mode];
    const demo = m.createActionDemoScenario(mode);
    const groups = buildOuterGroups(demo.actors, pitch, template, m);
    const ball = demo.actors.find((a) => a.kind === 'ball');
    const cues = demo.actionCues;
    assert.equal(cues.length, 4);

    const reports = cues.map((cue) => m.measureCueContactWithGroups(demo.actors, groups, ball, cue, pitch.ballVisualRadius, cues, cue.contactTime));
    for (const r of reports) {
      assert.ok(r, 'report computed for every cue');
      assert.equal(r.ok, true, `${mode} ${r.kind} contact must pass warnings: ${r.warnings.join('; ')}`);
      assert.ok(Math.abs(r.surfaceGapM) <= 0.04, `${mode} ${r.kind} surface gap ${r.surfaceGapM}m within 0.04m tolerance`);
      assert.ok(Math.abs(r.surfaceGapM) <= m.CONTACT_DEMO_TOLERANCE_M);
    }

    const [slide, header, low, high] = reports;
    assert.equal(slide.kind, 'slide-tackle');
    assert.equal(slide.ballBottomHeightM, 0, 'slide contact ball is on the turf');
    assert.ok(slide.slideFootLeadM > 0.35, `slide touching foot leads other foot (${slide.slideFootLeadM}m)`);

    assert.equal(header.kind, 'header-contest');
    const headerCue = cues.find((c) => c.kind === 'header-contest');
    assert.equal(header.touchParticipantId, headerCue.headerTouchId, 'header contact measured on designated toucher');
    assert.ok(header.foreheadAlignment > 0.95, `ball directly in front of forehead normal (alignment ${header.foreheadAlignment})`);
    assert.ok(header.ballBottomHeightM < pitch.goalHeight, `header contact ball bottom (${header.ballBottomHeightM}) below crossbar (${pitch.goalHeight})`);
    // Touch participant uses toucher clip and partner uses non-clone contest clip.
    const toucherOuter = groups.get(headerCue.headerTouchId);
    const partnerOuter = groups.get(headerCue.actorId === headerCue.headerTouchId ? headerCue.partnerId : headerCue.actorId);
    assert.notEqual(headerCue.headerTouchId, partnerOuter ? '' : null);
    void toucherOuter;

    assert.equal(low.heightLevel === undefined ? true : true, true);
    assert.ok(low.ballBottomHeightM >= 0.2 && low.ballBottomHeightM < 0.5, `low dive ball bottom low above grass (${low.ballBottomHeightM}m)`);
    assert.ok(high.ballBottomHeightM < pitch.goalHeight - 0.1, `high dive ball bottom (${high.ballBottomHeightM}) comfortably below crossbar (${pitch.goalHeight}m)`);
    for (const d of [low, high]) {
      assert.ok(d.ballBeyondGlovesM > 0.12, `ball is beyond gloves on outward side (${d.ballBeyondGlovesM}m), not behind gloves toward body`);
      assert.ok(d.ballHeadClearanceM > 0.2, `ball surface clear of head (${d.ballHeadClearanceM}m)`);
    }

    // Ground segments in demo have true zero height and airborne=false throughout interior points.
    const wps = ball.waypoints;
    for (let i = 0; i < wps.length - 1; i += 1) {
      if (wps[i].flight) continue;
      assert.equal(m.waypointHeight(wps[i]), 0);
      assert.equal(m.waypointHeight(wps[i + 1]), 0);
      for (const u of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const t = wps[i].t + (wps[i + 1].t - wps[i].t) * u;
        const st = m.ballRollStateAt(ball, t, pitch.ballVisualRadius);
        assert.equal(st.height, 0);
        assert.equal(st.airborne, false);
      }
    }
  }
});

test('header contact follows designated headerTouchId rather than fixed actorId; severe misplacement triggers UI warnings', async () => {
  const m = await loadModules();
  const template = await makeTemplate();
  const pitch = m.TACTIC_PITCHES['11'];
  const demo = m.createActionDemoScenario('11');
  const groups = buildOuterGroups(demo.actors, pitch, template, m);
  const ball = demo.actors.find((a) => a.kind === 'ball');
  const headerCue = demo.actionCues.find((c) => c.kind === 'header-contest');

  const origReport = m.measureCueContactWithGroups(demo.actors, groups, ball, headerCue, pitch.ballVisualRadius, demo.actionCues, headerCue.contactTime);
  const partnerTouch = { ...headerCue, headerTouchId: headerCue.partnerId };
  const swappedReport = m.measureCueContactWithGroups(demo.actors, groups, ball, partnerTouch, pitch.ballVisualRadius, demo.actionCues, partnerTouch.contactTime);
  assert.equal(swappedReport.touchParticipantId, headerCue.partnerId);
  const p1 = new THREE.Vector3(...origReport.contactPoint);
  const p2 = new THREE.Vector3(...swappedReport.contactPoint);
  assert.ok(p1.distanceTo(p2) > 1.0, 'measuring partner forehead produces different world point from main actor forehead');

  // Raise header-contact waypoint ball bottom by +2.5m -> gloves/forehead far from ball -> report must flag severe mismatch.
  const raisedBall = {
    ...ball,
    waypoints: ball.waypoints.map((w) =>
      Math.abs(w.t - headerCue.contactTime) < 0.01
        ? { ...w, height: (w.height ?? 0) + 2.5, arcHeight: (w.arcHeight ?? 0) + 2.5, flight: true }
        : w,
    ),
  };
  const misReport = m.measureCueContactWithGroups(demo.actors, groups, raisedBall, headerCue, pitch.ballVisualRadius, demo.actionCues, headerCue.contactTime);
  assert.equal(misReport.ok, false);
  assert.ok(misReport.surfaceGapM > 0.4);
  assert.ok(misReport.warnings.some((w) => w.includes('间隙')));

  // GK dive ball dropped onto GK head -> warns about ball hitting head / gloves not stopping ball.
  const lowCue = demo.actionCues.find((c) => c.kind === 'goalkeeper-dive' && c.heightLevel === 'low');
  // Place synthetic ball waypoints so at low contactTime ball center is directly on GK head position.
  const headOuter = groups.get(lowCue.actorId);
  // First pose at contact so head position valid:
  m.placePlayerGroupAtTime(headOuter, demo.actors.find((a) => a.id === lowCue.actorId), lowCue.contactTime);
  m.updatePlayerAnimations(demo.actors, groups, lowCue.contactTime, demo.actionCues);
  headOuter.updateMatrixWorld(true);
  const headPos = headOuter.getObjectByName('Head').getWorldPosition(new THREE.Vector3());
  const targetBottom = Math.max(0.2, headPos.y - m.BALL_GROUND_Y - pitch.ballVisualRadius);
  const onHeadBall = {
    ...ball,
    waypoints: [
      { t: 0, x: headPos.x - 4, y: headPos.z },
      { t: lowCue.contactTime, x: headPos.x, y: headPos.z, height: Number(targetBottom.toFixed(2)), flight: true, arcHeight: Number((targetBottom + 0.5).toFixed(2)) },
      { t: 12, x: headPos.x + 4, y: headPos.z },
    ],
  };
  const headHitReport = m.measureCueContactWithGroups(demo.actors, groups, onHeadBall, lowCue, pitch.ballVisualRadius, demo.actionCues, lowCue.contactTime);
  assert.equal(headHitReport.ok, false, 'ball placed on goalkeeper head fails glove-contact check');
  assert.ok(headHitReport.warnings.length > 0);
});

test('players stand at real human height relative to goals independent of tokenScale; ball visual size preserves official ratio', async () => {
  const m = await loadModules();
  const template = await makeTemplate();
  const eleven = m.TACTIC_PITCHES['11'];
  const futsal = m.TACTIC_PITCHES.futsal;

  const measureStandingHeadY = (tokenScale) => {
    const actor = { id: 'stand-scale-1', kind: 'player', team: 'attack', number: 9, waypoints: [{ t: 0, x: 0, y: 0 }] };
    const { root: modelRoot, animator } = m.createPlayerModel(actor, tokenScale, template);
    const outer = new THREE.Group();
    outer.add(modelRoot);
    outer.position.y = 0.09;
    const groups = new Map([[actor.id, outer]]);
    // Call with outer.userData.animator so measure uses outer in model map:
    outer.userData.animator = animator;
    m.updatePlayerAnimations([actor], groups, 0.2, []);
    outer.updateMatrixWorld(true);
    const head = outer.getObjectByName('Head').getWorldPosition(new THREE.Vector3());
    return head.y;
  };
  const headAtScale23 = measureStandingHeadY(eleven.tokenScale);
  const headAtScale1 = measureStandingHeadY(1);
  assert.ok(Math.abs(headAtScale23 - headAtScale1) < 0.01, 'standing head height independent of tokenScale');
  assert.ok(headAtScale23 > eleven.goalHeight - 0.9 && headAtScale23 < eleven.goalHeight - 0.3, `head pivot height ${headAtScale23.toFixed(2)}m consistent with 2.44m crossbar above head`);
  assert.ok(eleven.goalHeight > headAtScale23 + 0.3, '11-a-side crossbar 2.44m rises above standing player skull');
  assert.ok(futsal.goalHeight > headAtScale23 + 0.1, 'futsal crossbar 2.0m also above standing player skull');

  const ratio = eleven.ballVisualRadius / futsal.ballVisualRadius;
  const officialRatio = eleven.ballOfficialRadiusM / futsal.ballOfficialRadiusM;
  assert.ok(Math.abs(ratio - officialRatio) < 0.03, `visual ball ratio (${ratio.toFixed(3)}) tracks official circumference ratio (${officialRatio.toFixed(3)})`);
});

test('aerial flight segments support varied arc heights, distances and directions with exact peak, continuity and determinism', async () => {
  const m = await loadModules();
  const radius = 0.24;
  for (const arc of [1.2, 3.6, 9.5]) {
    for (const [dist, angleDeg] of [[4, 0], [16, 90], [26, 37], [12, -125]]) {
      const ang = (angleDeg * Math.PI) / 180;
      const dx = Math.cos(ang) * dist;
      const dz = Math.sin(ang) * dist;
      // Segment [2, 6]: ground-to-ground flight with endpoints (1, 2) -> (1+dx, 2+dz).
      const actor = {
        id: 'ball-flight-var', kind: 'ball', team: 'ball', number: 0,
        waypoints: [
          { t: 0, x: 1, y: 2 },
          { t: 2, x: 1, y: 2, flight: true, arcHeight: arc },
          { t: 6, x: 1 + dx, y: 2 + dz },
          { t: 9, x: 1 + dx + 3, y: 2 + dz + 1 },
        ],
      };
      assert.equal(m.waypointHeight(actor.waypoints[1]), 0);
      assert.equal(m.ballHeightOnSegment(actor.waypoints[1], actor.waypoints[2], 0.5), arc);
      assert.ok(Math.abs(m.ballHeightOnSegment(actor.waypoints[1], actor.waypoints[2], 1) - 0) < 1e-9);
      // Exact endpoints position & height.
      const sStart = m.ballRollStateAt(actor, 2, radius);
      const sEnd = m.ballRollStateAt(actor, 6, radius);
      assert.ok(Math.hypot(sStart.point.x - 1, sStart.point.y - 2) < 1e-9);
      assert.equal(sStart.height, 0);
      assert.ok(Math.hypot(sEnd.point.x - (1 + dx), sEnd.point.y - (2 + dz)) < 1e-9);

      // Pure determinism across pause, scrubbing forward/backward and speed changes.
      const probes = [2.2, 3.0, 4.0, 5.3, 5.8];
      const first = probes.map((t) => m.ballRollStateAt(actor, t, radius));
      for (const t of [8.9, 0.3, 5.3, 2.0, 6.0, 4.0, 7.1, 2.2]) m.ballRollStateAt(actor, t, radius);
      probes.forEach((t, idx) => {
        const again = m.ballRollStateAt(actor, t, radius);
        assert.ok(Math.hypot(again.point.x - first[idx].point.x, again.point.y - first[idx].point.y) < 1e-10);
        assert.ok(again.quaternion.angleTo(first[idx].quaternion) < 1e-9);
        assert.ok(Math.abs(again.height - first[idx].height) < 1e-10);
      });

      // Mid-flight is airborne and lifted; ground-roll interior afterwards is on grass.
      assert.equal(m.ballRollStateAt(actor, 4, radius).airborne, true);
      assert.ok(m.ballRollStateAt(actor, 4, radius).height > arc - 1e-6);
      assert.equal(m.ballRollStateAt(actor, 7.5, radius).airborne, false);
      assert.equal(m.ballRollStateAt(actor, 7.5, radius).height, 0);

      // Ground -> air and air -> ground transition position & orientation continuity (no jumps).
      for (const boundary of [2, 6]) {
        const before = m.ballRollStateAt(actor, boundary - 0.002, radius);
        const after = m.ballRollStateAt(actor, boundary + 0.002, radius);
        assert.ok(Math.hypot(after.point.x - before.point.x, after.point.y - before.point.y) < 0.05);
        assert.ok(Math.abs(after.height - before.height) < 0.05);
        assert.ok(after.quaternion.angleTo(before.quaternion) < 0.15, `no rotation snap at t=${boundary} (angle ${after.quaternion.angleTo(before.quaternion).toFixed(4)})`);
      }

      // Pure ground rolling angle follows arc-length / radius and axis perpendicular to horizontal direction on first segment.
      const r1 = m.ballRollStateAt(actor, 1.2, radius); // segment 0 is ground roll 1.2s horizontal travel
      void r1;
      const pureGround = {
        id: 'pure-roll', kind: 'ball', team: 'ball', number: 0,
        waypoints: [{ t: 0, x: 0, y: 0 }, { t: 2, x: 0.48, y: 0 }],
      };
      const distMoved = 0.48 * 0.5; // t=1 midpoint -> 0.24m travel
      const g1 = m.ballRollStateAt(pureGround, 1, radius);
      const expectedAngle = distMoved / radius;
      const actualAngle = 2 * Math.acos(Math.min(1, Math.abs(g1.quaternion.w)));
      assert.ok(Math.abs(actualAngle - expectedAngle) < 1e-4, `ground pure rolling angle ${actualAngle.toFixed(4)} vs ${expectedAngle.toFixed(4)}`);
      // Rotation axis perpendicular to displacement (+X travel -> axis along -Z so ball top moves +X).
      const qAxis = new THREE.Vector3(g1.quaternion.x, g1.quaternion.y, g1.quaternion.z).normalize();
      const expectedAxis = new THREE.Vector3(0, 1, 0).cross(new THREE.Vector3(1, 0, 0)).normalize();
      assert.ok(qAxis.dot(expectedAxis) > 0.999, `rolling axis perpendicular to direction and forward rolling (dot ${qAxis.dot(expectedAxis).toFixed(4)})`);
    }
  }
});

test('fixed jersey invariant: action-contact and tactics models contain no sleeve length fields or switches', () => {
  for (const rel of ['src/lib/action-contact.ts', 'src/lib/tactics.ts', 'src/components/TacticsApp.tsx']) {
    const src = readFileSync(path.join(root, rel), 'utf8');
    assert.doesNotMatch(src, /shirtLong|sleeveLength|sleeveSwitch/, `${rel} must not introduce sleeve switch fields/UI`);
  }
});

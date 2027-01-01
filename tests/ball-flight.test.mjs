import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const result = await build({
  stdin: {
    contents: `
      export * from './src/lib/ball-motion.ts';
      export { TACTIC_PITCHES, normalizeTacticScenario, actorPointAt } from './src/lib/tactics.ts';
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
const m = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);

function close(a, b, tol = 1e-4, msg = '') {
  assert.ok(Math.abs(a - b) <= tol, `${msg} expected ${a} ≈ ${b}`);
}

function angleDeg(q0, q1) {
  return (2 * Math.acos(Math.min(1, Math.abs(q0.dot(q1)))) * 180) / Math.PI;
}

function makeBall(waypoints) {
  return { id: 'ball-flight-01', kind: 'ball', team: 'ball', number: 0, waypoints };
}

test('ground-to-ground flight segment reaches exact apex height at midpoint and exact ground endpoints', () => {
  for (const [arc, dx, dz] of [[4, 14, 0], [9.5, -22, 16], [2.2, 3, -5]]) {
    const actor = makeBall([
      { t: 1, x: -3, y: 5, flight: true, arcHeight: arc },
      { t: 4, x: -3 + dx, y: 5 + dz },
    ]);
    close(m.ballHeightAtTime(actor, 0), 0, 1e-6);
    close(m.ballHeightAtTime(actor, 1), 0, 1e-6);
    close(m.ballHeightAtTime(actor, 2.5), arc, 1e-6, 'midpoint apex');
    close(m.ballHeightAtTime(actor, 4), 0, 1e-6);
    const hA = m.ballHeightAtTime(actor, 1.75);
    const hB = m.ballHeightAtTime(actor, 3.25);
    close(hA, hB, 1e-6, 'symmetric heights around midpoint for equal endpoint heights');
    assert.ok(hA < arc && hA > 0, 'curve arches smoothly below apex');

    const mid = m.ballRollStateAt(actor, 2.5, 0.4);
    close(mid.point.x, -3 + dx / 2, 1e-5);
    close(mid.point.y, 5 + dz / 2, 1e-5);
    assert.equal(mid.airborne, true);
    assert.ok(mid.airTraveledDistance > 0);
  }
});

test('elevated waypoints respect editable endpoint heights and arcHeight follows independent of segment endpoints', () => {
  const actor = makeBall([
    { t: 0, x: 0, y: 0, height: 1.2, flight: true, arcHeight: 8 },
    { t: 2, x: 10, y: -6, height: 2.4 },
  ]);
  close(m.ballHeightAtTime(actor, 0), 1.2, 1e-6);
  close(m.ballHeightAtTime(actor, 1), 8, 1e-6);
  close(m.ballHeightAtTime(actor, 2), 2.4, 1e-6);
  // Non-flight segments interpolate height linearly between endpoints.
  const mixed = makeBall([
    { t: 0, x: 0, y: 0, height: 0 },
    { t: 2, x: 5, y: 0, height: 4 },
  ]);
  close(m.ballHeightAtTime(mixed, 1), 2, 1e-6);
});

test('flight spin axis is horizontal, perpendicular to travel and uses air spin rather than ground rolling formula', () => {
  const { ballRollStateAt, THREE, AIR_SPIN_RADIUS_FACTOR } = m;
  const radius = 0.4;
  const roll = makeBall([
    { t: 0, x: 0, y: 0 },
    { t: 2, x: 8, y: 0 },
  ]);
  const air = makeBall([
    { t: 0, x: 0, y: 0, flight: true, arcHeight: 5 },
    { t: 2, x: 8, y: 0 },
  ]);
  const sRoll = ballRollStateAt(roll, 0.25, radius);
  const sAir = ballRollStateAt(air, 0.25, radius);
  // At t=0.25 horizontal displacement is dx=1.0m along +X: rotation axis is +Z? cross(UP, X) = (0,1,0)x(1,0,0) = (0,0,-1) -> axis along -Z.
  const dqRoll = sRoll.quaternion.clone();
  const dqAir = sAir.quaternion.clone();
  const axisAir = new THREE.Vector3(dqAir.x, dqAir.y, dqAir.z);
  if (dqAir.w < 0) axisAir.negate();
  axisAir.normalize();
  close(axisAir.y, 0, 1e-5, 'air spin axis must be horizontal');
  const travelDir = new THREE.Vector3(1, 0, 0);
  close(axisAir.dot(travelDir), 0, 1e-5, 'air spin axis perpendicular to horizontal travel');

  const expectedGroundAngle = (1.0 / radius) * 0.125 * 8; // 0.25/2 * 8 = 1m traveled -> angle = 1/radius
  const expectedAngleGround = 1 / radius;
  void expectedGroundAngle;
  const angleRoll = 2 * Math.acos(Math.min(1, Math.abs(dqRoll.w)));
  const angleAir = 2 * Math.acos(Math.min(1, Math.abs(dqAir.w)));
  close(angleRoll, expectedAngleGround, 1e-4, 'ground segment uses rolling angle distance/radius');
  close(angleAir, expectedAngleGround / AIR_SPIN_RADIUS_FACTOR, 1e-4, 'flight segment uses distinct air spin rate');
  assert.ok(Math.abs(angleAir - angleRoll) > 0.5, 'air rotation is clearly not ground rolling formula');
});

test('orientation and height are continuous across ground↔air and flight→landing boundaries and roll resumes after landing', () => {
  const { ballRollStateAt } = m;
  const radius = 0.45;
  const actor = makeBall([
    { t: 0, x: 0, y: 0 },
    { t: 1, x: 4, y: 0, flight: true, arcHeight: 6 },
    { t: 3, x: 12, y: 4 },
    { t: 5, x: 12.6, y: 4.4 },
  ]);
  for (const tb of [1, 3]) {
    const before = ballRollStateAt(actor, tb - 1e-4, radius);
    const at = ballRollStateAt(actor, tb, radius);
    const after = ballRollStateAt(actor, tb + 1e-4, radius);
    close(at.height, before.height, 1e-2);
    close(at.height, after.height, 1e-2);
    close(Math.hypot(at.point.x - before.point.x, at.point.y - before.point.y), Math.hypot(after.point.x - at.point.x, after.point.y - at.point.y), 5e-4);
    assert.ok(angleDeg(before.quaternion, at.quaternion) < 1.2, `orientation continuous before boundary t=${tb}`);
    assert.ok(angleDeg(after.quaternion, at.quaternion) < 1.2, `orientation continuous after boundary t=${tb}`);
  }

  // After landing (t=3→5 pure ground segment): orientation change matches ground rolling on segment displacement.
  const q3 = ballRollStateAt(actor, 3, radius).quaternion;
  const qEnd = ballRollStateAt(actor, 5, radius).quaternion;
  const dq = qEnd.clone().multiply(q3.clone().invert()).normalize();
  const angle = (2 * Math.acos(Math.min(1, Math.abs(dq.w))) * 180) / Math.PI;
  const horizLen = Math.hypot(0.6, 0.4);
  close(angle, (horizLen / radius) * (180 / Math.PI), 0.05, 'rolling resumes with distance/radius after landing');
});

test('pause, playback speed changes, loop wrap and scrubbing backwards/forwards are exact pure-time functions', () => {
  const actor = makeBall([
    { t: 0, x: -4, y: -2, flight: true, arcHeight: 7 },
    { t: 2, x: 6, y: 4 },
    { t: 5, x: 14, y: -1 },
  ]);
  const duration = 5;
  const wrapTime = (t) => ((t % duration) + duration) % duration;
  const ref = m.ballRollStateAt(actor, 3.2, 0.4);
  const refQ = ref.quaternion.toArray();

  const visitOrder = [0.2, 4.8, 1.1, 3.2, 4.99, 0, 3.2, 0.7, 3.2];
  for (const t of visitOrder) m.ballRollStateAt(actor, t, 0.4);
  assert.deepEqual(m.ballRollStateAt(actor, 3.2, 0.4).quaternion.toArray(), refQ);

  // Simulated speed multiplier or loop wrap maps different wall clocks to identical timeline time.
  const wallA = 3.2; // 1x for 3.2s
  const wallB = 1.6; // 2x for 1.6s -> 3.2s
  assert.deepEqual(m.ballRollStateAt(actor, wallA, 0.4).quaternion.toArray(), m.ballRollStateAt(actor, wallB * 2, 0.4).quaternion.toArray());
  const wrapQ = m.ballRollStateAt(actor, wrapTime(duration + 3.2), 0.4).quaternion.toArray();
  for (let i = 0; i < 4; i += 1) close(wrapQ[i], refQ[i], 1e-12, 'loop wrap orientation tolerance');

  // Pause plateau at fixed time keeps position and orientation unchanged.
  const pauseA = m.ballRollStateAt(actor, 2.4, 0.4);
  const pauseB = m.ballRollStateAt(actor, 2.4, 0.4);
  assert.deepEqual(pauseA.point, pauseB.point);
  assert.deepEqual(pauseA.quaternion.toArray(), pauseB.quaternion.toArray());
});

test('updateBallRolling lifts group by segment height, keeps bottom reference consistent and updates shadow/drop line', () => {
  const { THREE } = m;
  const pitch = m.TACTIC_PITCHES['11'];
  const radius = pitch.ballVisualRadius;
  const actor = makeBall([
    { t: 0, x: 0, y: 0, flight: true, arcHeight: 5 },
    { t: 2, x: 10, y: 0 },
    { t: 4, x: 16, y: 0 },
  ]);
  const outer = new THREE.Group();
  const ballGroup = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius), new THREE.MeshBasicMaterial());
  mesh.position.y = radius;
  ballGroup.add(mesh);
  ballGroup.userData.ballMesh = mesh;
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(radius, 8), new THREE.MeshBasicMaterial());
  ballGroup.add(shadow);
  ballGroup.userData.ballShadow = shadow;
  const dropGeo = new THREE.BufferGeometry();
  dropGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
  const drop = new THREE.Line(dropGeo);
  ballGroup.add(drop);
  ballGroup.userData.ballDropLine = drop;
  outer.add(ballGroup);
  const groups = new Map([[actor.id, ballGroup]]);

  m.updateBallRolling([actor], groups, 1, radius);
  assert.equal(ballGroup.userData.ballHeight, 5);
  close(ballGroup.position.y, m.BALL_GROUND_Y + 5, 1e-6);
  close(ballGroup.position.x, 5, 1e-6);
  assert.ok(drop.visible, 'drop reference line visible when airborne');
  const shadowOpacityHigh = shadow.material.opacity;
  const shadowScaleHigh = shadow.scale.x;

  m.updateBallRolling([actor], groups, 4, radius);
  assert.equal(ballGroup.userData.ballHeight, 0);
  close(ballGroup.position.y, m.BALL_GROUND_Y, 1e-6);
  assert.equal(drop.visible, false);
  assert.ok(shadow.material.opacity > shadowOpacityHigh && shadowScaleHigh > shadow.scale.x, 'ground shadow grows softer/larger with altitude');

  // Editor arc preview points match actual ball center trajectory.
  const pts = m.ballFlightArcPreviewPoints(actor, 0, radius, 20);
  for (let i = 0; i <= 20; i += 2) {
    const t = 0 + (i / 20) * 2;
    const st = m.ballRollStateAt(actor, t, radius);
    close(pts[i].x, st.point.x, 1e-5);
    close(pts[i].z, st.point.y, 1e-5);
    close(pts[i].y, m.BALL_GROUND_Y + st.height + radius, 1e-5);
  }
});

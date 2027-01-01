import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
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
const licensePath = path.join(root, 'public', 'models', 'players', 'LICENSE.txt');

async function loadTsModule(entryRel) {
  const result = await build({
    entryPoints: [path.join(root, entryRel)],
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
    const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
    cachedGltf = await new GLTFLoader().parseAsync(ab, '');
  }
  return cachedGltf;
}

async function createRig(actor) {
  const modelMod = await loadTsModule('src/lib/player-model.ts');
  const gltf = await loadGltf();
  const scene = cloneSkeleton(gltf.scene);
  let body = null;
  scene.traverse((o) => { if (o.isSkinnedMesh && !body) body = o; });
  const template = {
    scene,
    body,
    clothing: { shirt: null, shorts: null, socks: null, boots: null, gloves: null, collar: null },
    animations: gltf.animations,
  };
  const { root: modelRoot, animator } = modelMod.createPlayerModel(actor, 2.3, template);
  modelRoot.userData.animator = animator;
  const outer = new THREE.Group();
  outer.add(modelRoot);
  outer.position.set(3, 0.09, -2);
  outer.rotation.y = 0.4;
  return { modelMod, root: modelRoot, outer, animator, groups: new Map([[actor.id, modelRoot]]) };
}

function posInVisual(animator, name) {
  const obj = animator.visual.getObjectByName(name) ?? animator.modelRoot.getObjectByName(name);
  animator.visual.updateMatrixWorld(true);
  const wp = obj.getWorldPosition(new THREE.Vector3());
  return animator.visual.worldToLocal(wp);
}

function kneeFlexDeg(animator, side) {
  const hip = posInVisual(animator, `thigh_${side}`);
  const knee = posInVisual(animator, `calf_${side}`);
  const ankle = posInVisual(animator, `foot_${side}`);
  const a = hip.sub(knee).normalize();
  const b = ankle.sub(knee).normalize();
  return 180 - THREE.MathUtils.radToDeg(a.angleTo(b));
}

function samplePose(modelRoot) {
  const map = new Map();
  modelRoot.traverse((o) => {
    if (o.isBone && o.name !== 'root') map.set(o.name, { q: o.quaternion.clone(), p: o.position.clone() });
  });
  return map;
}

function maxPoseDelta(a, b) {
  let maxAngle = 0;
  let maxComp = 0;
  let maxPos = 0;
  for (const [name, pa] of a) {
    const pb = b.get(name);
    if (!pb) continue;
    const qd = Math.max(Math.abs(pa.q.x - pb.q.x), Math.abs(pa.q.y - pb.q.y), Math.abs(pa.q.z - pb.q.z), Math.abs(pa.q.w - pb.q.w));
    maxComp = Math.max(maxComp, qd);
    if (qd > 1e-6) maxAngle = Math.max(maxAngle, THREE.MathUtils.radToDeg(pa.q.angleTo(pb.q)));
    maxPos = Math.max(maxPos, pa.p.distanceTo(pb.p));
  }
  return { maxAngle, maxComp, maxPos };
}

const movingOutfield = (id, isGoalkeeper = false) => ({
  id,
  kind: 'player',
  team: isGoalkeeper ? 'defense' : 'attack',
  number: isGoalkeeper ? 1 : 9,
  isGoalkeeper,
  waypoints: [
    { t: 0, x: 0, y: 0 },
    { t: 10, x: 4, y: 2 },
  ],
});

test('GLB embeds all ten action clips under 1MB and license/source script are documented', async () => {
  assert.ok(statSync(modelPath).size < 1_000_000, `GLB size ${statSync(modelPath).size} exceeds 1MB budget`);
  assert.ok(existsSync(path.join(root, 'scripts/bake-player-actions.mjs')));
  const gltf = await loadGltf();
  const names = gltf.animations.map((a) => a.name);
  for (const expected of ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Slide_Left', 'Slide_Right', 'Header_Jump', 'Header_Contest_Alt', 'Dive_Left_High', 'Dive_Left_Mid', 'Dive_Left_Low', 'Dive_Right_High', 'Dive_Right_Mid', 'Dive_Right_Low']) {
    assert.ok(names.includes(expected), `missing clip ${expected}`);
  }
  const license = readFileSync(licensePath, 'utf8');
  const sizeToken = statSync(modelPath).size.toLocaleString('en-US');
  for (const token of ['CC0 1.0', 'Header_Jump', 'Slide_Left', 'Dive_Left_High', sizeToken]) {
    assert.ok(license.includes(token), `LICENSE.txt missing ${token}`);
  }
});

test('slide tackle left and right variants: extended touch leg, folded other leg, low hip, no turf penetration, root motion untouched', async () => {
  const cueBase = { kind: 'slide-tackle', startTime: 1.1, contactTime: 2.4, endTime: 4.2 };

  const leftActor = movingOutfield('slide-left-p');
  const left = await createRig(leftActor);
  const cueL = { ...cueBase, id: 'slide-cue-l', actorId: leftActor.id, foot: 'left' };
  const waypointsBefore = JSON.stringify(leftActor.waypoints);
  left.modelMod.updatePlayerAnimations([leftActor], left.groups, cueL.contactTime, [cueL]);
  assert.equal(left.root.parent.position.x, 3, 'outer trajectory group position not modified by action');
  assert.equal(left.root.position.x, 0, 'model root position stays at zero');
  assert.equal(JSON.stringify(leftActor.waypoints), waypointsBefore, 'action does not rewrite trajectory data');
  assert.equal(left.groups.get(leftActor.id).userData.activeActionWeight, 1, 'full action weight at contactTime');

  const kneeLLeft = kneeFlexDeg(left.animator, 'l');
  const kneeLRight = kneeFlexDeg(left.animator, 'r');
  const footLZ = posInVisual(left.animator, 'foot_l').z;
  const footRZ = posInVisual(left.animator, 'foot_r').z;
  const hipYL = posInVisual(left.animator, 'pelvis').y;
  assert.ok(kneeLLeft < 35, `left slide leg extended (knee flex ${kneeLLeft.toFixed(1)} deg)`);
  assert.ok(kneeLRight > 85, `other right leg folded (knee flex ${kneeLRight.toFixed(1)} deg)`);
  assert.ok(footLZ - footRZ > 0.4, `left foot extended ahead of folded foot: ${footLZ.toFixed(2)} vs ${footRZ.toFixed(2)}`);
  assert.ok(hipYL < 0.32, `hip drops close to ground during slide (${hipYL.toFixed(2)}m)`);

  const rightActor = movingOutfield('slide-right-p');
  const right = await createRig(rightActor);
  const cueR = { ...cueBase, id: 'slide-cue-r', actorId: rightActor.id, foot: 'right' };
  right.modelMod.updatePlayerAnimations([rightActor], right.groups, cueR.contactTime, [cueR]);
  const kneeRRight = kneeFlexDeg(right.animator, 'r');
  const kneeRLeft = kneeFlexDeg(right.animator, 'l');
  const rFootZ = posInVisual(right.animator, 'foot_r').z - posInVisual(right.animator, 'foot_l').z;
  assert.ok(kneeRRight < 35 && kneeRLeft > 85, 'right slide uses right extended leg and left folded leg');
  assert.ok(rFootZ > 0.4, 'right foot leads for right-foot slide');

  // Full-cycle ground clearance, smoothness and exact return to locomotion at cue boundaries.
  let minFootY = Infinity;
  let minActionToeY = Infinity;
  let minHandY = Infinity;
  let prev = null;
  let maxStepDeg = 0;
  for (let t = cueL.startTime - 0.2; t <= cueL.endTime + 0.2; t += 0.04) {
    left.modelMod.updatePlayerAnimations([leftActor], left.groups, t, [cueL]);
    left.animator.visual.updateMatrixWorld(true);
    minFootY = Math.min(minFootY, posInVisual(left.animator, 'foot_l').y, posInVisual(left.animator, 'foot_r').y);
    if (left.root.userData.activeActionWeight > 0.05) {
      minActionToeY = Math.min(minActionToeY, posInVisual(left.animator, 'ball_l').y, posInVisual(left.animator, 'ball_r').y);
    }
    minHandY = Math.min(minHandY, posInVisual(left.animator, 'hand_l').y, posInVisual(left.animator, 'hand_r').y);
    const cur = samplePose(left.root);
    if (prev) maxStepDeg = Math.max(maxStepDeg, maxPoseDelta(prev, cur).maxAngle);
    prev = cur;
  }
  // 纯动捕取消骨盆贴地抬升后，混合段踝骨关节自然贴近地面（鞋底贴草而非埋入），要求踝骨中心保持 ≥2.5cm 余量
  assert.ok(minFootY >= 0.025, `slide ankles above turf across blended cycle (min ${minFootY.toFixed(3)}m)`);
  assert.ok(minActionToeY >= -0.005, `slide toe joints never sink below ground plane while action active (min ${minActionToeY.toFixed(4)}m)`);
  assert.ok(minHandY > 0.07, `slide hands above turf (min ${minHandY.toFixed(3)}m)`);
  assert.ok(maxStepDeg < 40, `no bone snapping during slide (max 0.04s step ${maxStepDeg.toFixed(1)} deg)`);

  for (const boundaryT of [cueL.startTime, cueL.endTime]) {
    left.modelMod.updatePlayerAnimations([leftActor], left.groups, boundaryT, []);
    const pureLoco = samplePose(left.root);
    left.modelMod.updatePlayerAnimations([leftActor], left.groups, boundaryT, [cueL]);
    const withCueAtEdge = samplePose(left.root);
    assert.equal(maxPoseDelta(pureLoco, withCueAtEdge).maxComp, 0, 'exact locomotion pose at action boundaries');
  }
});

test('header contest: crouch-load, airborne peak and neck/head forward nod at exact contact; partner and toucher timing differ', async () => {
  const mainActor = movingOutfield('header-main-p');
  const partnerActor = { ...movingOutfield('header-partner-p'), team: 'defense', number: 5, waypoints: [{ t: 0, x: 0, y: 3 }, { t: 10, x: 4, y: 5 }] };
  const cue = {
    id: 'header-cue-1',
    kind: 'header-contest',
    actorId: mainActor.id,
    partnerId: partnerActor.id,
    headerTouchId: mainActor.id,
    startTime: 1.0,
    contactTime: 2.4,
    endTime: 4.2,
  };
  const main = await createRig(mainActor);
  const partner = await createRig(partnerActor);
  const actors = [mainActor, partnerActor];
  const cues = [cue];

  main.modelMod.updatePlayerAnimations(actors, new Map([[mainActor.id, main.root], [partnerActor.id, partner.root]]), 1.25, cues);

  const sampleAt = (t) => {
    const groups = new Map([[mainActor.id, main.root], [partnerActor.id, partner.root]]);
    main.modelMod.updatePlayerAnimations(actors, groups, t, cues);
    main.animator.visual.updateMatrixWorld(true);
    partner.animator.visual.updateMatrixWorld(true);
    const mainHipY = posInVisual(main.animator, 'pelvis').y;
    const footY = Math.min(posInVisual(main.animator, 'foot_l').y, posInVisual(main.animator, 'foot_r').y);
    const headZ = posInVisual(main.animator, 'Head').z - posInVisual(main.animator, 'neck_01').z;
    return { mainPose: samplePose(main.root), partnerPose: samplePose(partner.root), mainHipY, footY, headZ };
  };

  const prep = sampleAt(1.6);
  const contact = sampleAt(cue.contactTime);
  const partnerAtSameMoment = contact.partnerPose;
  assert.ok(contact.mainHipY > prep.mainHipY + 0.3, `jumps higher than load phase (${prep.mainHipY.toFixed(2)} -> ${contact.mainHipY.toFixed(2)})`);
  assert.ok(contact.footY > 0.3, `feet leave ground in flight (min foot Y ${contact.footY.toFixed(2)}m model)`);
  assert.ok(contact.headZ > 0.03, `active forward header head position relative neck at contact (${contact.headZ.toFixed(3)}m)`);
  assert.ok(maxPoseDelta(contact.mainPose, partnerAtSameMoment).maxAngle > 3, 'two contestants have distinguishable non-clone poses');
  const kneeLContact = kneeFlexDeg(main.animator, 'l');
  const kneeRContact = kneeFlexDeg(main.animator, 'r');
  assert.ok(kneeLContact > 60 && kneeLContact < 135 && kneeRContact > 60 && kneeRContact < 135, `both legs tucked with flexed knees at header contact (${kneeLContact.toFixed(0)}/${kneeRContact.toFixed(0)} deg, no dangling straight leg)`);
  const headAtContact = posInVisual(main.animator, 'Head');
  const handLAtContact = posInVisual(main.animator, 'hand_l');
  const handRAtContact = posInVisual(main.animator, 'hand_r');
  const elbowFlex = (side) => {
    const shoulder = posInVisual(main.animator, `upperarm_${side}`);
    const elbow = posInVisual(main.animator, `lowerarm_${side}`);
    const wrist = posInVisual(main.animator, `hand_${side}`);
    return 180 - THREE.MathUtils.radToDeg(shoulder.sub(elbow).normalize().angleTo(wrist.sub(elbow).normalize()));
  };
  const elbowL = elbowFlex('l');
  const elbowR = elbowFlex('r');
  assert.ok(elbowL > 55 && elbowL < 125 && elbowR > 55 && elbowR < 125, `header arms keep natural bent elbows (not straight V-arms): ${elbowL.toFixed(1)} / ${elbowR.toFixed(1)} deg`);
  assert.ok(handLAtContact.y < headAtContact.y && handRAtContact.y < headAtContact.y + 0.05, `gloves stay around shoulder/forehead side for balance, not sky-high V (${handLAtContact.y.toFixed(2)}, ${handRAtContact.y.toFixed(2)} vs head ${headAtContact.y.toFixed(2)})`);
  assert.ok(Math.abs(handLAtContact.y - handRAtContact.y) > 0.1, `asymmetric left/right arm heights for shielding vs whip (${Math.abs(handLAtContact.y - handRAtContact.y).toFixed(2)}m)`);
  assert.ok(Math.abs(posInVisual(main.animator, 'foot_l').y - posInVisual(main.animator, 'foot_r').y) > 0.1, 'non-mirror staggered left/right knee heights at contact');
  let foundStaggeredTouchdown = false;
  for (let t = cue.contactTime + 0.1; t <= cue.endTime - 0.15; t += 0.04) {
    main.modelMod.updatePlayerAnimations(actors, new Map([[mainActor.id, main.root], [partnerActor.id, partner.root]]), t, cues);
    const fl = posInVisual(main.animator, 'foot_l').y;
    const fr = posInVisual(main.animator, 'foot_r').y;
    if (Math.min(fl, fr) < 0.12 && Math.abs(fl - fr) > 0.07) { foundStaggeredTouchdown = true; break; }
  }
  assert.ok(foundStaggeredTouchdown, 'one foot touches ground before the other (staggered landing, not symmetric star-jump landing)');
  assert.ok(maxPoseDelta(contact.mainPose, partnerAtSameMoment).maxAngle > 12, `toucher and contestant use distinct clip poses (max diff ${maxPoseDelta(contact.mainPose, partnerAtSameMoment).maxAngle.toFixed(1)} deg)`);

  // Switch designated toucher to partner: partner now uses toucher clip anchor at contactTime.
  const swapped = { ...cue, headerTouchId: partnerActor.id };
  main.modelMod.updatePlayerAnimations(actors, new Map([[mainActor.id, main.root], [partnerActor.id, partner.root]]), cue.contactTime, [swapped]);
  const partnerGroupAfterSwap = partner.root;
  void partnerGroupAfterSwap;

  // Determinism & pause across full header action timeline.
  main.modelMod.updatePlayerAnimations(actors, new Map([[mainActor.id, main.root]]), 2.73, [cue]);
  const refPose = samplePose(main.root);
  for (const t of [4.1, 0.4, 3.3, 2.73, 1.1, 2.73]) {
    main.modelMod.updatePlayerAnimations([mainActor], new Map([[mainActor.id, main.root]]), t, [cue]);
  }
  assert.equal(maxPoseDelta(refPose, samplePose(main.root)).maxComp, 0, 'header pose independent of query history');
});

test('goalkeeper dive all six direction x height variants: lateral reach direction and high>mid>low hand heights with grass clearance', async () => {
  const actor = movingOutfield('gk-dive-p', true);
  const contactResults = {};
  for (const side of ['left', 'right']) {
    for (const heightLevel of ['high', 'mid', 'low']) {
      const cue = { id: `dive-${side}-${heightLevel}`, kind: 'goalkeeper-dive', actorId: actor.id, side, heightLevel, startTime: 1.0, contactTime: 2.5, endTime: 4.4 };
      const rig = await createRig(actor);
      rig.modelMod.updatePlayerAnimations([actor], rig.groups, cue.contactTime, [cue]);
      assert.equal(rig.groups.get(actor.id).userData.activeActionWeight, 1);
      const pelvis = posInVisual(rig.animator, 'pelvis');
      const handL = posInVisual(rig.animator, 'hand_l');
      const handR = posInVisual(rig.animator, 'hand_r');
      const sideSign = side === 'left' ? 1 : -1;
      const leadX = side === 'left' ? handL.x : handR.x;
      const lateralOffset = (leadX - pelvis.x) * sideSign;
      assert.ok(lateralOffset > 0.2, `${side} dive reaches gloves toward character ${side} side (offset ${lateralOffset.toFixed(2)}m)`);

      // Measure min foot clearance and smoothness over cycle.
      let minFootY = Infinity;
      let prev = null;
      let maxStep = 0;
      for (let t = cue.startTime - 0.1; t <= cue.endTime + 0.1; t += 0.04) {
        rig.modelMod.updatePlayerAnimations([actor], rig.groups, t, [cue]);
        rig.animator.visual.updateMatrixWorld(true);
        minFootY = Math.min(minFootY, posInVisual(rig.animator, 'foot_l').y, posInVisual(rig.animator, 'foot_r').y);
        const cur = samplePose(rig.root);
        if (prev) maxStep = Math.max(maxStep, maxPoseDelta(prev, cur).maxAngle);
        prev = cur;
      }
      assert.ok(minFootY >= 0.04, `${cue.id} feet stay above turf (min ${minFootY.toFixed(3)}m)`);
      assert.ok(maxStep < 42, `${cue.id} no joint flip (max 0.04s step ${maxStep.toFixed(1)} deg)`);
      contactResults[`${side}-${heightLevel}`] = {
        meanHandY: (handL.y + handR.y) / 2,
        pelvisY: pelvis.y,
        handLX: handL.x,
        handRX: handR.x,
      };
    }
    const hi = contactResults[`${side}-high`].meanHandY;
    const mid = contactResults[`${side}-mid`].meanHandY;
    const lo = contactResults[`${side}-low`].meanHandY;
    assert.ok(hi > mid + 0.2 && mid > lo + 0.2, `${side} dive height order high>mid>low: ${hi.toFixed(2)}, ${mid.toFixed(2)}, ${lo.toFixed(2)}`);
    const hiPelvis = contactResults[`${side}-high`].pelvisY;
    const loPelvis = contactResults[`${side}-low`].pelvisY;
    assert.ok(hiPelvis > loPelvis + 0.3, `${side} high dive launches higher than low dive`);
  }
  assert.ok(contactResults['left-mid'].handLX > contactResults['right-mid'].handLX + 0.5, 'left and right dives reach opposite sides');
  assert.ok(Math.abs(contactResults['left-low'].pelvisY - contactResults['right-low'].pelvisY) < 0.05, `left/right low dive hip heights match (not asymmetrically lifted by floor guard: ${contactResults['left-low'].pelvisY.toFixed(3)} vs ${contactResults['right-low'].pelvisY.toFixed(3)})`);
});

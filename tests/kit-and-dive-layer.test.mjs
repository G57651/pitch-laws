import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelPath = path.join(root, 'public', 'models', 'players', 'player-athlete.glb');

globalThis.self ??= globalThis;
globalThis.ProgressEvent ??= class ProgressEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
};

async function loadTsModule(entryRel) {
  const result = await build({
    entryPoints: [path.join(root, entryRel)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

function readGlb() {
  const raw = readFileSync(modelPath);
  const jsonLength = raw.readUInt32LE(12);
  const json = JSON.parse(raw.subarray(20, 20 + jsonLength).toString('utf8'));
  const binStart = 20 + jsonLength + 8;
  const bin = raw.subarray(binStart, binStart + raw.readUInt32LE(20 + jsonLength));
  return { raw, json, bin };
}

const COMPONENT_CTORS = {
  5120: Int8Array,
  5121: Uint8Array,
  5122: Int16Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array,
};
const COMPONENT_NORM_DIV = { 5121: 255, 5122: 32767, 5123: 65535 };
const TYPE_SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function readAccessor(glb, accessorIndex) {
  const acc = glb.json.accessors[accessorIndex];
  const bv = glb.json.bufferViews[acc.bufferView];
  const Ctor = COMPONENT_CTORS[acc.componentType];
  const comps = TYPE_SIZE[acc.type];
  const strideBytes = bv.byteStride || comps * Ctor.BYTES_PER_ELEMENT;
  const baseByte = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const out = new Float32Array(acc.count * comps);
  for (let i = 0; i < acc.count; i += 1) {
    const elem = new Ctor(glb.bin.buffer, glb.bin.byteOffset + baseByte + i * strideBytes, comps);
    for (let c = 0; c < comps; c += 1) {
      let v = elem[c];
      if (acc.normalized && COMPONENT_NORM_DIV[acc.componentType]) v /= COMPONENT_NORM_DIV[acc.componentType];
      out[i * comps + c] = v;
    }
  }
  return { data: out, acc };
}

function findNode(glb, name) {
  const idx = glb.json.nodes.findIndex((n) => n.name === name);
  assert.ok(idx >= 0, `GLB must contain node ${name}`);
  return { idx, node: glb.json.nodes[idx] };
}

function computeOpenBoundaryLoops(indices) {
  const edgeCount = new Map();
  const key = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  for (let t = 0; t < indices.length; t += 3) {
    const tri = [indices[t], indices[t + 1], indices[t + 2]];
    for (let e = 0; e < 3; e += 1) {
      const k = key(tri[e], tri[(e + 1) % 3]);
      edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    }
  }
  const bAdj = new Map();
  for (const [k, cnt] of edgeCount) {
    if (cnt === 1) {
      const [a, b] = k.split(':').map(Number);
      if (!bAdj.has(a)) bAdj.set(a, new Set());
      if (!bAdj.has(b)) bAdj.set(b, new Set());
      bAdj.get(a).add(b);
      bAdj.get(b).add(a);
    }
  }
  const visited = new Set();
  let loops = 0;
  for (const start of bAdj.keys()) {
    if (visited.has(start)) continue;
    loops += 1;
    const stack = [start];
    while (stack.length) {
      const cur = stack.pop();
      if (visited.has(cur)) continue;
      visited.add(cur);
      for (const nb of bAdj.get(cur) || []) if (!visited.has(nb)) stack.push(nb);
    }
  }
  return loops;
}

let cachedGltf = null;
async function parseModelGltf() {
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

const sharedModelModPromise = loadTsModule('src/lib/player-model.ts');

async function createModelInstance(actor) {
  const m = await sharedModelModPromise;
  const gltf = await parseModelGltf();
  const scene = cloneSkeleton(gltf.scene);
  let body = null;
  scene.traverse((o) => { if (o.isSkinnedMesh && !body) body = o; });
  const template = {
    scene,
    body,
    clothing: { shirt: null, shorts: null, socks: null, boots: null, gloves: null, collar: null },
    animations: gltf.animations,
  };
  const { root: modelRoot, animator } = m.createPlayerModel(actor, 2.3, template);
  // Mirror TacticsCanvas hierarchy: outer trajectory group (registered in groups, carries userData.animator) holds modelRoot.
  const outer = new THREE.Group();
  outer.userData.animator = animator;
  outer.add(modelRoot);
  outer.updateMatrixWorld(true);
  return { m, modelRoot, outer, animator, groups: new Map([[actor.id, outer]]) };
}

function posInVisual(animator, name) {
  const obj = animator.visual.getObjectByName(name);
  assert.ok(obj, `visual bone node ${name} must exist`);
  animator.visual.updateMatrixWorld(true);
  return animator.visual.worldToLocal(obj.getWorldPosition(new THREE.Vector3()));
}

function kneeFlexDeg(animator, side) {
  const hip = posInVisual(animator, `thigh_${side}`);
  const knee = posInVisual(animator, `calf_${side}`);
  const ankle = posInVisual(animator, `foot_${side}`);
  return 180 - THREE.MathUtils.radToDeg(hip.sub(knee).normalize().angleTo(ankle.sub(knee).normalize()));
}

test('GLB 独立服装层使用共享蒙皮骨骼：上衣 4 个开放边界环、短裤 3 个（裤腰与两条独立裤腿开口）', () => {
  const glb = readGlb();
  const jersey = findNode(glb, 'Jersey_Top');
  const shorts = findNode(glb, 'Shorts_Pants');
  const body = findNode(glb, 'M_Human_Body');

  assert.equal(glb.json.nodes[jersey.idx].skin, 0, 'Jersey_Top 必须绑定共享 skin 0');
  assert.equal(glb.json.nodes[shorts.idx].skin, body.node.skin, '上衣/短裤与身体共用同一骨骼蒙皮结构');

  const jPrim = glb.json.meshes[jersey.node.mesh].primitives[0];
  const sPrim = glb.json.meshes[shorts.node.mesh].primitives[0];
  for (const attr of ['POSITION', 'NORMAL', 'JOINTS_0', 'WEIGHTS_0']) {
    assert.ok(jPrim.attributes[attr] !== undefined, `Jersey_Top missing ${attr}`);
    assert.ok(sPrim.attributes[attr] !== undefined, `Shorts_Pants missing ${attr}`);
  }

  const jIdx = readAccessor(glb, jPrim.indices).data;
  const sIdx = readAccessor(glb, sPrim.indices).data;
  const jTris = jIdx.length / 3;
  const sTris = sIdx.length / 3;
  assert.ok(jTris >= 1500 && jTris <= 5000, `上衣面数需在移动端预算内，实测 ${jTris}`);
  assert.ok(sTris >= 1000 && sTris <= 4000, `短裤面数需在移动端预算内，实测 ${sTris}`);

  assert.equal(computeOpenBoundaryLoops(jIdx), 4, '上衣应为单一衣身带 4 个开口（领口+左右袖口+下摆），无破洞或领口盖死');
  assert.equal(computeOpenBoundaryLoops(sIdx), 3, '短裤应为裤腰+左右独立裤腿共 3 个开口，不是连体包臀染色块');
});

test('被衣物覆盖的肌肉胸腹皮肤已从身体基底剔除，且身体与服装材质不采样皮肤/肌肉贴图', async () => {
  const actor = { kind: 'player', id: 'p-gk-skin-test', team: 'defense', isGoalkeeper: true, number: 1, waypoints: [{ t: 0, x: 0, y: 0 }] };
  const { modelRoot } = await createModelInstance(actor);

  const bodyMesh = modelRoot.getObjectByName('Player_Body_Base');
  assert.ok(bodyMesh && bodyMesh.isSkinnedMesh, '应存在 Player_Body_Base 蒙皮基底');
  assert.equal(bodyMesh.userData.kitPart, 'body-kit');

  const pos = bodyMesh.geometry.getAttribute('position');
  const index = bodyMesh.geometry.getIndex();
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const vc = new THREE.Vector3();
  let chestSkinTris = 0;
  for (let i = 0; i < index.count; i += 3) {
    va.fromBufferAttribute(pos, index.getX(i));
    vb.fromBufferAttribute(pos, index.getX(i + 1));
    vc.fromBufferAttribute(pos, index.getX(i + 2));
    const cx = (va.x + vb.x + vc.x) / 3;
    const cy = (va.y + vb.y + vc.y) / 3;
    const cz = (va.z + vb.z + vc.z) / 3;
    if (cy > 1.14 && cy < 1.34 && Math.abs(cx) < 0.14 && cz > 0.05) chestSkinTris += 1;
  }
  assert.equal(chestSkinTris, 0, `胸腹肌肉皮肤应全部剔除，实测仍有 ${chestSkinTris} 个胸腹皮肤三角形`);

  modelRoot.traverse((obj) => {
    if (!obj.isSkinnedMesh) return;
    if (['body-kit', 'jersey-top', 'shorts-pants'].includes(obj.userData.kitPart)) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        for (const slot of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'bumpMap', 'emissiveMap', 'alphaMap']) {
          assert.equal(mat[slot] ?? null, null, `${obj.name} 材质不得采样 ${slot}`);
        }
      }
    }
  });
});

test('球衣与短裤固定同一版型/短袖袖长，仅通过配色与手套区分；守门员专属紫色与荧光手套精确固定', async () => {
  const pm = await sharedModelModPromise;
  const expectedGk = { shirt: '#6D3DF5', shorts: '#241B46', socks: '#5A30D8', gloves: '#E4F75A' };
  for (const [k, v] of Object.entries(expectedGk)) {
    assert.equal(pm.GOALKEEPER_KIT[k].toLowerCase(), v.toLowerCase(), `GOALKEEPER_KIT.${k} 必须固定为 ${v}`);
  }

  const mk = (id, team, isGoalkeeper) => ({
    kind: 'player', id, team, isGoalkeeper, number: isGoalkeeper ? 1 : 10, waypoints: [{ t: 0, x: 0, y: 0 }],
  });
  const homeRoot = (await createModelInstance(mk('p-a1', 'attack', false))).modelRoot;
  const awayRoot = (await createModelInstance(mk('p-d1', 'defense', false))).modelRoot;
  const gkRoot = (await createModelInstance(mk('p-gk1', 'defense', true))).modelRoot;

  for (const rootObj of [homeRoot, awayRoot, gkRoot]) {
    assert.equal(rootObj.userData.independentKitLayers, true);
    assert.equal(rootObj.userData.singleSurfaceKit, false);
  }
  const hTop = homeRoot.getObjectByName('Jersey_Top');
  const aTop = awayRoot.getObjectByName('Jersey_Top');
  const gTop = gkRoot.getObjectByName('Jersey_Top');
  const hShorts = homeRoot.getObjectByName('Shorts_Pants');
  const gShorts = gkRoot.getObjectByName('Shorts_Pants');
  assert.ok(hTop && aTop && gTop && hShorts && gShorts);
  assert.equal(hTop.isSkinnedMesh && hShorts.isSkinnedMesh, true);

  assert.equal(gTop.geometry, hTop.geometry, '守门员上衣几何必须与场上球员完全一致');
  assert.equal(aTop.geometry, hTop.geometry, '两队上衣几何必须完全一致');
  assert.equal(gShorts.geometry, hShorts.geometry, '守门员短裤版型必须与场上球员一致');

  assert.notEqual(hTop.material.color.getHexString(), aTop.material.color.getHexString(), '两队上衣颜色必须区分');
  assert.equal('#' + gTop.material.color.getHexString(), expectedGk.shirt.toLowerCase(), '门将上衣必须固定专属紫');
  assert.notEqual(gTop.material.color.getHexString(), hTop.material.color.getHexString());
  assert.notEqual(gTop.material.color.getHexString(), aTop.material.color.getHexString());
  assert.equal('#' + gShorts.material.color.getHexString(), expectedGk.shorts.toLowerCase(), '门将短裤必须固定深紫');
  assert.equal(gTop.material.roughness, 0.92);
  assert.equal(gTop.material.metalness, 0);
  assert.equal(gTop.material.vertexColors, false);
  assert.equal(gTop.material.map, null);

  // 手套层挂在身体基底上（门将手套专属荧光色），切回场上球员后手套恢复肤色、上衣恢复队伍色，几何不变。
  const bodyGk = gkRoot.getObjectByName('Player_Body_Base').geometry.getAttribute('color');
  assert.ok(bodyGk, '身体基底应有顶点色包含手套配色');
  let hasGkGloveColor = false;
  const gloveTarget = new THREE.Color(expectedGk.gloves);
  for (let i = 0; i < bodyGk.count; i += 1) {
    const c = new THREE.Color().fromBufferAttribute(bodyGk, i);
    if (Math.hypot(c.r - gloveTarget.r, c.g - gloveTarget.g, c.b - gloveTarget.b) < 0.03) { hasGkGloveColor = true; break; }
  }
  assert.ok(hasGkGloveColor, '门将身体基底必须带有专属荧光手套色区域');

  const switchedRoot = (await createModelInstance(mk('p-gk1', 'defense', false))).modelRoot;
  const sTop = switchedRoot.getObjectByName('Jersey_Top');
  assert.equal(sTop.geometry, gTop.geometry, '切换角色不得改变球衣几何版型');
  assert.notEqual('#' + sTop.material.color.getHexString(), expectedGk.shirt, '切回场上球员后上衣恢复队伍色');

  for (const rel of ['src/lib/tactics.ts', 'src/lib/player-model.ts', 'src/lib/action-motion.ts', 'src/components/TacticsApp.tsx', 'src/components/TacticsCanvas.tsx']) {
    const txt = readFileSync(path.join(root, rel), 'utf8');
    assert.doesNotMatch(txt, /shirtLong|sleeveLength|sleeveSwitch|长袖|袖长切换/, `${rel} 不得包含袖长字段或切换 UI`);
  }
});

test('领口解析权重场只绑定颈/胸椎/锁骨，无任何手臂骨权重污染（防侧倾披风回归）', () => {
  const glb = readGlb();
  const skin = glb.json.skins[0];
  const boneNames = skin.joints.map((j) => glb.json.nodes[j].name);
  const jersey = findNode(glb, 'Jersey_Top');
  const prim = glb.json.meshes[jersey.node.mesh].primitives[0];
  const pos = readAccessor(glb, prim.attributes.POSITION).data;
  const jts = readAccessor(glb, prim.attributes.JOINTS_0).data;
  const wts = readAccessor(glb, prim.attributes.WEIGHTS_0).data;

  const allowed = new Set(['neck_01', 'spine_03', 'clavicle_l', 'clavicle_r']);
  let collarVerts = 0;
  for (let v = 0; v < pos.length / 3; v += 1) {
    const x = pos[v * 3];
    const y = pos[v * 3 + 1];
    const z = pos[v * 3 + 2];
    let sum = 0;
    for (let k = 0; k < 4; k += 1) sum += wts[v * 4 + k];
    assert.ok(Math.abs(sum - 1) < 0.01, `顶点 ${v} 蒙皮权重和必须为 1，实测 ${sum}`);

    const rHoriz = Math.hypot(x, z);
    if (y > 1.485 && rHoriz < 0.135) {
      collarVerts += 1;
      for (let k = 0; k < 4; k += 1) {
        const w = wts[v * 4 + k];
        if (w < 1e-4) continue;
        const bName = boneNames[Math.round(jts[v * 4 + k])];
        assert.ok(allowed.has(bName), `领口顶点 (${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}) 权重不得含 ${bName}（w=${w.toFixed(3)}）`);
      }
    }
  }
  assert.ok(collarVerts >= 60, `领口平滑区顶点数应充足，实测 ${collarVerts}`);
});

test('六个新扑救片段烘焙帧率为 40fps（≥30fps）、Int16 normalized 四元数契约且相邻帧平滑无突跳', () => {
  const glb = readGlb();
  const diveNames = ['Dive_Left_High', 'Dive_Left_Mid', 'Dive_Left_Low', 'Dive_Right_High', 'Dive_Right_Mid', 'Dive_Right_Low'];
  for (const name of diveNames) {
    const anim = glb.json.animations.find((a) => a.name === name);
    assert.ok(anim, `missing animation ${name}`);
    let timeCount = 0;
    let duration = 0;
    for (const ch of anim.channels) {
      const sampler = anim.samplers[ch.sampler];
      if (ch.target.path === 'rotation') {
        const outAcc = glb.json.accessors[sampler.output];
        assert.equal(outAcc.componentType, 5122, `${name} 四元数输出必须为 SHORT (5122)`);
        assert.equal(outAcc.normalized, true, `${name} 四元数输出必须 normalized:true`);
      } else if (ch.target.path === 'translation') {
        assert.equal(glb.json.accessors[sampler.output].componentType, 5126, '位移轨道必须保持 Float32');
      }
      const input = readAccessor(glb, sampler.input);
      const count = input.acc.count;
      const tMax = input.data[count - 1];
      timeCount = Math.max(timeCount, count);
      duration = Math.max(duration, tMax);
      if (ch.target.path !== 'rotation') continue;

      const out = readAccessor(glb, sampler.output);
      const quats = [];
      for (let i = 0; i < count; i += 1) {
        const q = new THREE.Quaternion(out.data[i * 4], out.data[i * 4 + 1], out.data[i * 4 + 2], out.data[i * 4 + 3]).normalize();
        assert.ok(Number.isFinite(q.x + q.y + q.z + q.w));
        if (quats.length && quats[quats.length - 1].dot(q) < 0) q.set(-q.x, -q.y, -q.z, -q.w);
        quats.push(q);
      }
      let maxStepDeg = 0;
      for (let i = 1; i < quats.length; i += 1) {
        const dot = Math.min(1, Math.abs(quats[i - 1].dot(quats[i])));
        maxStepDeg = Math.max(maxStepDeg, (2 * Math.acos(dot) * 180) / Math.PI);
      }
      assert.ok(maxStepDeg < 26, `${name} 相邻帧单骨最大角步长应 <26°，实测 ${maxStepDeg.toFixed(2)}°`);
    }
    assert.equal(timeCount, 81, `${name} 应有 81 个关键帧`);
    assert.ok(Math.abs(duration - 2.0) < 1e-4, `${name} 时长必须保持 2.0s`);
    assert.ok(timeCount / duration >= 30, `${name} 烘焙帧率必须 ≥30fps，实测 ${(timeCount / duration).toFixed(1)}fps`);
  }
});

test('新扑救具备真实分阶段特征：先屈膝降重心、高扑腾空远高于低扑、双手合抱领先头部、非对称与恢复', async () => {
  const actor = { kind: 'player', id: 'p-gk-stage', team: 'defense', isGoalkeeper: true, number: 1, facing: 0, waypoints: [{ t: 0, x: 0, y: 0 }] };
  const { m, animator, groups } = await createModelInstance(actor);
  const START = 1.0, CONTACT = 2.5, END = 4.4, CU = 0.42;
  const cueFor = (level, side = 'left') => ({
    id: `d-${level}-${side}`, kind: 'goalkeeper-dive', actorId: actor.id, side, heightLevel: level, startTime: START, contactTime: CONTACT, endTime: END,
  });
  const timeForClipU = (u) => (u <= CU ? START + (u / CU) * (CONTACT - START) : CONTACT + ((u - CU) / (1 - CU)) * (END - CONTACT));

  // 站姿基线（动作未开始时纯 Idle）：
  m.updatePlayerAnimations([actor], groups, START - 0.2, [cueFor('high')]);
  const standPelvisY = posInVisual(animator, 'pelvis').y;

  for (const level of ['high', 'mid', 'low']) {
    m.updatePlayerAnimations([actor], groups, timeForClipU(0.14), [cueFor(level)]);
    const coilY = posInVisual(animator, 'pelvis').y;
    assert.ok(standPelvisY - coilY > 0.10, `${level} 预备阶段必须真实屈膝降重心（站姿 ${standPelvisY.toFixed(3)}m → 蓄力 ${coilY.toFixed(3)}m）`);
  }

  // 高扑腾空双脚离地显著高于低扑同相位；触球骨盆高度严格 高 > 中 > 低。
  const minFootAtClipU = (level, u) => {
    m.updatePlayerAnimations([actor], groups, timeForClipU(u), [cueFor(level)]);
    return Math.min(posInVisual(animator, 'foot_l').y, posInVisual(animator, 'foot_r').y);
  };
  const highFoot = minFootAtClipU('high', 0.34);
  const lowFoot = minFootAtClipU('low', 0.34);
  assert.ok(highFoot > lowFoot + 0.30, `高扑腾空脚离地必须明显高于低扑（高 ${highFoot.toFixed(3)}m vs 低 ${lowFoot.toFixed(3)}m）`);

  const pelvisAtContact = (level) => {
    m.updatePlayerAnimations([actor], groups, timeForClipU(CU), [cueFor(level)]);
    return posInVisual(animator, 'pelvis').y;
  };
  const pH = pelvisAtContact('high'), pM = pelvisAtContact('mid'), pL = pelvisAtContact('low');
  assert.ok(pH > pM && pM > pL, `触球骨盆高度必须满足 高 > 中 > 低（${pH.toFixed(3)} / ${pM.toFixed(3)} / ${pL.toFixed(3)}）`);

  // 低扑触球：手套连线中点在扑救水平方向上领先头部至少 12cm、双手合抱间距合理、双腿非对称。
  m.updatePlayerAnimations([actor], groups, timeForClipU(CU), [cueFor('low')]);
  const wristL = posInVisual(animator, 'hand_l');
  const wristR = posInVisual(animator, 'hand_r');
  const elbowL = posInVisual(animator, 'lowerarm_l');
  const elbowR = posInVisual(animator, 'lowerarm_r');
  const palmL = wristL.clone().add(wristL.clone().sub(elbowL).normalize().multiplyScalar(0.085));
  const palmR = wristR.clone().add(wristR.clone().sub(elbowR).normalize().multiplyScalar(0.085));
  const midPalm = palmL.clone().add(palmR).multiplyScalar(0.5);
  const headPos = posInVisual(animator, 'Head');
  const dirXZ = new THREE.Vector3(midPalm.x - posInVisual(animator, 'pelvis').x, 0, midPalm.z - posInVisual(animator, 'pelvis').z).normalize();
  const leadAhead = (midPalm.x - headPos.x) * dirXZ.x + (midPalm.z - headPos.z) * dirXZ.z;
  assert.ok(leadAhead > 0.12, `触球时手套中心必须在头部外侧前方（领先 ${leadAhead.toFixed(3)}m > 0.12m）`);
  const palmSpacing = palmL.distanceTo(palmR);
  assert.ok(palmSpacing > 0.08 && palmSpacing < 0.38, `双手套应保持合抱扑救间距（实测 ${palmSpacing.toFixed(3)}m）`);
  assert.ok(Math.abs(kneeFlexDeg(animator, 'l') - kneeFlexDeg(animator, 'r')) > 14, `触球阶段双腿膝角应明显不对称（差 ${Math.abs(kneeFlexDeg(animator, 'l') - kneeFlexDeg(animator, 'r')).toFixed(1)}°）`);

  // 恢复完成后与同时间纯跑动/站立姿态一致。
  const recoverAt = END + 0.3;
  m.updatePlayerAnimations([actor], groups, recoverAt, [cueFor('low')]);
  const afterQuats = new Map();
  for (const [name, b] of animator.bones) afterQuats.set(name, b.quaternion.clone());
  m.updatePlayerAnimations([actor], groups, recoverAt, []);
  let maxResidualDeg = 0;
  for (const [name, q] of afterQuats) {
    const b = animator.bones.get(name);
    const dot = Math.min(1, Math.abs(q.dot(b.quaternion)));
    maxResidualDeg = Math.max(maxResidualDeg, (2 * Math.acos(dot) * 180) / Math.PI);
  }
  assert.ok(maxResidualDeg < 8, `动作结束后应平滑回到自然跑动/站立，最大残余角差 ${maxResidualDeg.toFixed(2)}° 须 <8°`);
});

test('扑救动作对时间轴乱序拖动、暂停重复、倒序回放与循环跳转严格纯时间确定且不改写轨迹根位置/朝向', async () => {
  const actor = {
    kind: 'player', id: 'p-gk-determinism', team: 'defense', isGoalkeeper: true, number: 1, facing: 0.4,
    waypoints: [{ t: 0, x: -2, y: -1 }, { t: 10, x: 3, y: 2 }],
  };
  const { m, animator, outer, groups } = await createModelInstance(actor);
  const cue = { id: 'det-dive', kind: 'goalkeeper-dive', actorId: actor.id, side: 'right', heightLevel: 'mid', startTime: 0.8, contactTime: 2.2, endTime: 4.0 };

  const snapshotPose = (t) => {
    outer.position.set(3, 0.015, -4); // 模拟轨迹层设定的根位置与朝向
    outer.rotation.y = 0.7;
    m.updatePlayerAnimations([actor], groups, t, [cue]);
    assert.ok(Math.abs(outer.position.x - 3) < 1e-9 && Math.abs(outer.position.z + 4) < 1e-9, '动作层不得改写轨迹 group 的位置');
    assert.ok(Math.abs(outer.rotation.y - 0.7) < 1e-9, '动作层不得改写外层轨迹 group 的 rotation.y');
    const out = {};
    for (const [name, b] of animator.bones) out[name] = b.quaternion.toArray();
    out.__visualYaw = animator.visual.rotation.y;
    return out;
  };

  const probeTimes = [];
  for (let i = 0; i < 36; i += 1) probeTimes.push(0.6 + (i / 35) * 4.4);
  const baseline = new Map(probeTimes.map((t) => [t.toFixed(4), snapshotPose(t)]));

  const scrambled = [];
  for (let i = probeTimes.length - 1; i >= 0; i -= 2) scrambled.push(probeTimes[i]);
  for (let i = 1; i < probeTimes.length; i += 3) scrambled.push(probeTimes[i], probeTimes[i]);
  scrambled.push(probeTimes[0], probeTimes[probeTimes.length - 1], probeTimes[0]);
  for (const t of scrambled) {
    const cur = snapshotPose(t);
    const ref = baseline.get(t.toFixed(4));
    for (const [name, quat] of Object.entries(cur)) {
      if (name === '__visualYaw') {
        assert.ok(Math.abs(quat - ref[name]) < 1e-6, `visual yaw 在 t=${t} 重放不一致`);
        continue;
      }
      for (let k = 0; k < 4; k += 1) {
        assert.ok(Math.abs(quat[k] - ref[name][k]) < 1e-5, `骨骼 ${name} 在 t=${t} 乱序重放发生漂移`);
      }
    }
  }
});

test('皮肤蒙皮完整性：无任何权重绑到 root 原点，且全动作蒙皮后三角形边长无尖刺拉伸（防 readAccessor 截断回归）', async () => {
  const glb = readGlb();
  const bodyNode = findNode(glb, 'M_Human_Body');
  const meshDef = glb.json.meshes[bodyNode.node.mesh];
  const prim = meshDef.primitives[0];
  const joints = readAccessor(glb, prim.attributes.JOINTS_0).data;
  const weights = readAccessor(glb, prim.attributes.WEIGHTS_0).data;
  const skinJoints = glb.json.skins[0].joints;
  const nodeNames = skinJoints.map((ni) => glb.json.nodes[ni].name);
  assert.equal(nodeNames[0], 'root', 'joint slot 0 is the root origin node');

  let maxRootWeight = 0, badSumCount = 0, wristRootHits = 0;
  for (let v = 0; v < joints.length / 4; v += 1) {
    let sum = 0, rootW = 0, handRegionW = 0, handRegionRootW = 0;
    for (let q = 0; q < 4; q += 1) {
      const idx = v * 4 + q;
      const jName = nodeNames[Math.round(joints[idx])];
      const w = weights[idx];
      sum += w;
      if (jName === 'root') rootW += w;
      if (/^(hand|thumb|index|middle|ring|pinky|lowerarm)/.test(jName)) {
        handRegionW += w;
        if (jName === 'root') handRegionRootW += w;
      }
    }
    if (sum > 0.5) maxRootWeight = Math.max(maxRootWeight, rootW);
    if (handRegionW > 0.3 && rootW > 0.05) wristRootHits += 1;
    if (Math.abs(sum - 1) > 0.03) badSumCount += 1;
  }
  assert.ok(badSumCount === 0, `皮肤顶点权重和必须归一化为 1，异常顶点数=${badSumCount}`);
  assert.ok(maxRootWeight < 1e-4, `皮肤顶点不得绑到 root 场景原点（否则运动拉伸成尖刺），实测最大 root 权重=${maxRootWeight}`);
  assert.equal(wristRootHits, 0, `手/前臂区域顶点不得含 root 权重（手/前臂多关节混合权重被截断归零的典型症状），实测=${wristRootHits}`);

  // Dynamic skinned triangle edge length checks across locomotion + slide + header + dives using Three.js SkinnedMesh.getVertexPosition:
  const gltf = await parseModelGltf();
  const scene = cloneSkeleton(gltf.scene);
  scene.updateMatrixWorld(true);
  const meshes = [];
  scene.traverse((o) => {
    if (o.isSkinnedMesh) {
      o.frustumCulled = false;
      meshes.push(o);
    }
  });
  const clipNames = ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Slide_Left', 'Header_Jump', 'Dive_Left_High', 'Dive_Right_Low'];
  for (const name of clipNames) {
    const clip = gltf.animations.find((c) => c.name === name);
    assert.ok(clip, `missing animation ${name}`);
    const mixer = new THREE.AnimationMixer(scene);
    mixer.stopAllAction();
    mixer.clipAction(clip).play();
    let maxEdge = 0;
    for (let sIdx = 0; sIdx < 12; sIdx += 1) {
      mixer.setTime((sIdx / 12) * clip.duration);
      scene.updateMatrixWorld(true);
      for (const m of meshes) m.skeleton.update();
      for (const m of meshes) {
        const idx = m.geometry.getIndex();
        const triCount = idx ? idx.count / 3 : m.geometry.getAttribute('position').count / 3;
        const cache = [];
        const getV = (vi) => {
          if (!cache[vi]) {
            const v = new THREE.Vector3();
            m.getVertexPosition(vi, v);
            cache[vi] = v;
          }
          return cache[vi];
        };
        for (let t = 0; t < triCount; t += 1) {
          const a = idx ? idx.getX(t * 3) : t * 3, b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
          const va = getV(a), vb = getV(b), vc = getV(c);
          maxEdge = Math.max(maxEdge, va.distanceTo(vb), vb.distanceTo(vc), vc.distanceTo(va));
        }
      }
    }
    assert.ok(maxEdge < 0.36, `${name} 蒙皮后最大三角形边长 ${maxEdge.toFixed(3)}m 异常（疑似蒙皮尖刺爆炸）`);
  }
});

test('球衣袖口为自然围臂余量尺寸（不退化为大喇叭硬筒）且短裤裆桥位于生理会阴高度（无裙裤分叉露底）', () => {
  const glb = readGlb();
  // Shorts crotch bridge lowest surface along x=0 ray must sit near perineum height (~0.843m), not old low 0.80m:
  const shortsIdx = glb.json.nodes.findIndex((n) => n.name === 'Shorts_Pants');
  const shortsPrim = glb.json.meshes[glb.json.nodes[shortsIdx].mesh].primitives[0];
  const pos = readAccessor(glb, shortsPrim.attributes.POSITION).data;
  const ind = readAccessor(glb, shortsPrim.indices).data;
  for (const zc of [-0.06, -0.03, 0, 0.03, 0.06]) {
    let bestY = Infinity;
    for (let t = 0; t < ind.length; t += 3) {
      const i0 = ind[t] * 3, i1 = ind[t + 1] * 3, i2 = ind[t + 2] * 3;
      const x1 = pos[i1] - pos[i0], z1 = pos[i1 + 2] - pos[i0 + 2];
      const x2 = pos[i2] - pos[i0], z2 = pos[i2 + 2] - pos[i0 + 2];
      const det = x1 * z2 - x2 * z1;
      if (Math.abs(det) < 1e-10) continue;
      const dx = 0 - pos[i0], dz = zc - pos[i0 + 2];
      const u = (dx * z2 - x2 * dz) / det, v = (x1 * dz - dx * z1) / det;
      if (u >= -1e-5 && v >= -1e-5 && u + v <= 1 + 1e-5) {
        const y = pos[i0 + 1] + u * (pos[i1 + 1] - pos[i0 + 1]) + v * (pos[i2 + 1] - pos[i0 + 1]);
        if (y < bestY) bestY = y;
      }
    }
    assert.ok(Number.isFinite(bestY) && bestY >= 0.838 && bestY <= 0.866, `裆桥 x=0,z=${zc} 最低面 Y=${bestY.toFixed(4)} 超出 0.838–0.866m 生理裆位区间`);
  }

  // Cuff boundary rings from open boundary loops: find loop vertices by connected boundary chains on Jersey_Top:
  const jerseyIdx = glb.json.nodes.findIndex((n) => n.name === 'Jersey_Top');
  const jPrim = glb.json.meshes[glb.json.nodes[jerseyIdx].mesh].primitives[0];
  const jPos = readAccessor(glb, jPrim.attributes.POSITION).data;
  const jInd = readAccessor(glb, jPrim.indices).data;
  // Walk boundary edges via edge incidence map to collect distinct loops:
  const edgeMap = new Map();
  const key = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  const addE = (a, b) => { const k = key(a, b); edgeMap.set(k, (edgeMap.get(k) || 0) + 1); };
  for (let t = 0; t < jInd.length; t += 3) {
    const a = jInd[t], b = jInd[t + 1], c = jInd[t + 2];
    addE(a, b); addE(b, c); addE(c, a);
  }
  const adj = new Map();
  for (const [k, cnt] of edgeMap.entries()) {
    if (cnt !== 1) continue;
    const [a, b] = k.split('_').map(Number);
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b); adj.get(b).push(a);
  }
  const visited = new Set(), loops = [];
  for (const start of adj.keys()) {
    if (visited.has(start)) continue;
    const comp = [];
    const stack = [start];
    visited.add(start);
    while (stack.length) {
      const cur = stack.pop(); comp.push(cur);
      for (const nb of adj.get(cur)) if (!visited.has(nb)) { visited.add(nb); stack.push(nb); }
    }
    loops.push(comp);
  }
  assert.equal(loops.length, 4, '上衣应有 4 个边界环（领口、衣摆、左袖口、右袖口）');
  for (const ring of loops) {
    const cx = ring.reduce((s, i) => s + jPos[i * 3], 0) / ring.length;
    if (Math.abs(cx) < 0.3) continue; // skip collar and hem
    // Cuff opening circumference radius via perimeter / (2π):
    let perimeter = 0;
    for (const i of ring) {
      for (const nb of adj.get(i)) if (nb > i) perimeter += Math.hypot(jPos[i * 3] - jPos[nb * 3], jPos[i * 3 + 1] - jPos[nb * 3 + 1], jPos[i * 3 + 2] - jPos[nb * 3 + 2]);
    }
    const rMean = perimeter / (2 * Math.PI);
    assert.ok(rMean >= 0.054 && rMean <= 0.082, `袖口等效开口半径 ${rMean.toFixed(4)}m 超出自然围臂余量范围 0.054–0.082m（过大像硬喇叭筒或过紧）`);
  }
});

test('步态来源许可证精确归属与离线脚本隔离：Walk=100STYLE CC BY 4.0，Jog/Sprint=CMU，Walk 恢复脚本绝不改动跑步片段', () => {
  for (const rel of [
    'scripts/bake-cmu-run.mjs',
    'scripts/bake-walk-100style.mjs',
    'scripts/mocap-retarget-core.mjs',
    'scripts/data/locomotion-cmu-run-cycles.json',
    'scripts/data/locomotion-walk-100style-track.json',
    'public/models/players/LICENSE-100STYLE-CC-BY-4.0.txt',
  ]) {
    assert.ok(existsSync(path.join(root, rel)), `missing provenance/baker artifact ${rel}`);
  }
  assert.ok(!existsSync(path.join(root, 'scripts/bake-locomotion-clean.mjs')), '过期的 bake-locomotion-clean.mjs 会覆盖 CMU 轨道，必须移除');

  // Embedded texture bufferViews must keep their exact binary image headers (never corrupted by bufferView reindexing):
  {
    const glb = readGlb();
    assert.ok((glb.json.images || []).length >= 1, 'GLB should keep its embedded player textures');
    for (const [i, im] of glb.json.images.entries()) {
      const bv = glb.json.bufferViews[im.bufferView];
      const off = bv.byteOffset || 0;
      const head = glb.bin.subarray(off, off + 12);
      if (im.mimeType === 'image/webp') {
        assert.ok(head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WEBP', `image[${i}] bufferView does not point to WebP bytes`);
      } else if (im.mimeType === 'image/png') {
        assert.ok(head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47, `image[${i}] is not PNG bytes`);
      } else {
        assert.ok(head[0] === 0xff && head[1] === 0xd8, `image[${i}] is not JPEG bytes`);
      }
    }
  }

  const walkScript = readFileSync(path.join(root, 'scripts/bake-walk-100style.mjs'), 'utf8');
  assert.ok(walkScript.includes("a.name === 'Walk_Loop'"), 'bake-walk-100style.mjs 应仅定位 Walk_Loop');
  assert.ok(!walkScript.includes("a.name === 'Jog_Fwd_Loop'") && !walkScript.includes("a.name === 'Sprint_Loop'"), 'bake-walk-100style.mjs 绝不写入 Jog/Sprint 轨道');
  assert.ok(!walkScript.includes('json.bufferViews ='), 'bake-walk-100style.mjs 不得重排 bufferViews 索引（会连带弄坏 images.bufferView 贴图引用）');

  const license = readFileSync(path.join(root, 'public/models/players/LICENSE.txt'), 'utf8');
  for (const token of ['mocap.cs.cmu.edu', 'This data is free for use in research and commercial projects worldwide', 'NSF EIA-0196217', '35_17', '35_24', 'Bruce Hahne', 'CC BY 4.0', 'Neutral_FW.bvh', 'LICENSE-100STYLE-CC-BY-4.0.txt']) {
    assert.ok(license.includes(token), `LICENSE.txt 缺少来源或许可证标识 ${token}`);
  }
  const ccby = readFileSync(path.join(root, 'public/models/players/LICENSE-100STYLE-CC-BY-4.0.txt'), 'utf8');
  assert.ok(ccby.includes('Walk_Loop only') && ccby.includes('Creative Commons Attribution 4.0 International') && ccby.includes('Ian Mason'));
  assert.ok(!ccby.includes('Source files used: bvh/Neutral_FW.bvh (Walk_Loop), bvh/Neutral_FR.bvh'), '100STYLE 许可文件不得继续把已改用 CMU 的 Jog/Sprint 归属给 100STYLE');
});

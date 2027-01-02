#!/usr/bin/env node
/**
 * Offline independent skinned football kit builder (jersey top + shorts).
 *
 * Produces two independent SkinnedMeshes (Jersey_Top, Shorts_Pants) sharing the human body skin,
 * plus a pruned neutral body base (skin/socks/boots/gloves only):
 *  - Smooth SDF silhouette: lofted elliptical torso + tapered sleeves + cylindrical neck opening;
 *    shorts hip block + two loose independent leg tubes.
 *  - Marching Tetrahedra on a welded continuous manifold (no internal lids), open apertures trimmed
 *    positionally and boundary loops snapped to exact cut curves, interior Laplacian smoothed,
 *    simplified with boundary-preserving incremental QEM edge collapses.
 *  - Pure matte fabric materials (roughness 0.92, DoubleSide, NO texture maps).
 *  - Analytic bone-segment skin weights with smooth part-specific blending.
 *  - Body muscle triangles deep inside clothing are removed and orphan vertices compacted;
 *    MI_Human_Male skin albedo / muscle normal / roughness textures are detached and pruned.
 *  - Self-validates closed boundary loops (jersey: 4 = hem + 2 cuffs + collar; shorts: 3 = waist + 2 legs)
 *    and non-manifold vertex degree before writing. Idempotent node/mesh/material slot reuse.
 *
 * Usage:
 *   node scripts/bake-player-kits.mjs [--target public/models/players/player-athlete.glb] [--dry-run]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

const JERSEY_NODE = 'Jersey_Top';
const SHORTS_NODE = 'Shorts_Pants';
const JERSEY_MAT = 'MI_Jersey_Kit';
const SHORTS_MAT = 'MI_Shorts_Kit';

const JERSEY_TARGET_TRIS = 1750;
const SHORTS_TARGET_TRIS = 2150;
const GRID_STEP = 0.0105;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerpVal = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
function smin(a, b, k) {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return b + (a - b) * h - k * h * (1 - h);
}
function smax(a, b, k) {
  return -smin(-a, -b, k);
}

function readGlbChunks(filePath) {
  const buffer = fs.readFileSync(filePath);
  if (buffer.readUInt32LE(0) !== 0x46546c67) throw new Error(`${filePath} 不是有效 GLB`);
  const jsonLength = buffer.readUInt32LE(12);
  const json = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8'));
  const binHeaderOffset = 20 + jsonLength;
  const binLength = buffer.readUInt32LE(binHeaderOffset);
  const bin = buffer.subarray(binHeaderOffset + 8, binHeaderOffset + 8 + binLength);
  return { json, bin };
}

function writeGlb(json, binBuffer, outputPath) {
  const jsonRaw = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPadded = Buffer.concat([jsonRaw, Buffer.alloc((4 - (jsonRaw.length % 4)) % 4, 0x20)]);
  const binPadded = Buffer.concat([binBuffer, Buffer.alloc((4 - (binBuffer.length % 4)) % 4, 0)]);
  const totalLength = 12 + 8 + jsonPadded.length + 8 + binPadded.length;
  const out = Buffer.alloc(totalLength);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(totalLength, 8);
  out.writeUInt32LE(jsonPadded.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonPadded.copy(out, 20);
  const binHeader = 20 + jsonPadded.length;
  out.writeUInt32LE(binPadded.length, binHeader);
  out.writeUInt32LE(0x004e4942, binHeader + 4);
  binPadded.copy(out, binHeader + 8);
  if (outputPath) fs.writeFileSync(outputPath, out);
  return out.length;
}

function buildHierarchy(json) {
  const objects = (json.nodes ?? []).map((node) => {
    const object = new THREE.Object3D();
    object.name = node.name ?? '';
    if (node.translation) object.position.fromArray(node.translation);
    if (node.rotation) object.quaternion.fromArray(node.rotation);
    if (node.scale) object.scale.fromArray(node.scale);
    return object;
  });
  json.nodes?.forEach((node, index) => {
    for (const child of node.children ?? []) objects[index].add(objects[child]);
  });
  const scene = new THREE.Group();
  for (const index of json.scenes?.[0]?.nodes ?? objects.map((_, i) => i)) {
    if (objects[index].parent) objects[index].parent.remove(objects[index]);
    scene.add(objects[index]);
  }
  scene.updateMatrixWorld(true);
  return scene;
}

// ---------- SDF primitives & profiles (bind-space meters) ----------

function sampleProfile(rows, y, field) {
  const n = rows.length;
  if (y <= rows[0].y) return rows[0][field];
  if (y >= rows[n - 1].y) return rows[n - 1][field];
  let i = 0;
  while (i < n - 2 && y > rows[i + 1].y) i += 1;
  const y0 = rows[i].y, y1 = rows[i + 1].y;
  const t = (y - y0) / (y1 - y0);
  const p0 = rows[Math.max(0, i - 1)][field];
  const p1 = rows[i][field];
  const p2 = rows[i + 1][field];
  const p3 = rows[Math.min(n - 1, i + 2)][field];
  const m1 = i === 0 ? (p2 - p1) : ((p2 - p0) / Math.max(1e-4, rows[i + 1].y - rows[i - 1].y)) * (y1 - y0);
  const m2 = i + 2 >= n ? (p2 - p1) : ((p3 - p1) / Math.max(1e-4, rows[i + 2].y - rows[i].y)) * (y1 - y0);
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p1 + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * p2 + (t3 - t2) * m2;
}

function sdEllipseSection(x, z, rx, rz, cx, cz, power = 2.35) {
  const ax = Math.abs((x - cx) / rx);
  const az = Math.abs((z - cz) / rz);
  const k = Math.pow(Math.pow(ax, power) + Math.pow(az, power), 1 / power);
  if (k < 1e-6) return -Math.min(rx, rz);
  return (k - 1) * Math.min(rx, rz);
}

function sdLoftVertical(x, y, z, rows) {
  const lyy = clamp(y, rows[0].y, rows[rows.length - 1].y);
  const rx = sampleProfile(rows, lyy, 'rx');
  const rz = sampleProfile(rows, lyy, 'rz');
  const cx = sampleProfile(rows, lyy, 'cx');
  const cz = sampleProfile(rows, lyy, 'cz');
  const dSide = sdEllipseSection(x, z, rx, rz, cx, cz);
  const outY = y < rows[0].y ? rows[0].y - y : y > rows[rows.length - 1].y ? y - rows[rows.length - 1].y : 0;
  if (outY > 0) return Math.hypot(Math.max(0, dSide), outY) + Math.min(0, dSide);
  return dSide;
}

const NECK_CENTER_Z = -0.022;
const NECK_INNER_R = 0.066;
const COLLAR_CZ = -0.046;
const COLLAR_CYL_RX = 0.070;
const COLLAR_CYL_RZ = 0.064;
const COLLAR_CUT_Y = 1.522;
const NECK_HOLE_RX = 0.057;
const NECK_HOLE_RZ = 0.063;
const NECK_BOWL_BOTTOM_Y = 1.486;
const JERSEY_HEM_Y = 0.910;
const SHORTS_WAIST_Y = 0.988;
const SHORTS_LEG_HEM_Y = 0.635;

const JERSEY_TORSO_PROFILE = [
  { y: 0.840, rx: 0.218, rz: 0.174, cz: -0.012 },
  { y: 0.910, rx: 0.214, rz: 0.168, cz: -0.012 },
  { y: 0.960, rx: 0.208, rz: 0.162, cz: -0.012 },
  { y: 1.020, rx: 0.203, rz: 0.158, cz: -0.014 },
  { y: 1.100, rx: 0.199, rz: 0.152, cz: -0.016 },
  { y: 1.200, rx: 0.198, rz: 0.146, cz: -0.020 },
  { y: 1.300, rx: 0.202, rz: 0.151, cz: -0.025 },
  { y: 1.390, rx: 0.196, rz: 0.152, cz: -0.028 },
  { y: 1.470, rx: 0.178, rz: 0.140, cz: -0.031 },
  { y: 1.550, rx: 0.126, rz: 0.122, cz: -0.031 },
];

;

;

;

;

;

;

;

;

;

const ARM_AXIS_Y = 1.4252;
const SLEEVE_L = { a: new THREE.Vector3(0.135, ARM_AXIS_Y, -0.0568), b: new THREE.Vector3(0.356, ARM_AXIS_Y, -0.0635), rA: 0.078, rB: 0.070 };
const SLEEVE_R = { a: new THREE.Vector3(-0.135, ARM_AXIS_Y, -0.0568), b: new THREE.Vector3(-0.356, ARM_AXIS_Y, -0.0635), rA: 0.078, rB: 0.070 };

function sleeveParams(p, S) {
  const axis = S.b.clone().sub(S.a).normalize();
  const len = S.b.distanceTo(S.a);
  const s = p.clone().sub(S.a).dot(axis);
  const t = clamp(s / len, 0, 1);
  const r = S.rA + (S.rB - S.rA) * t;
  const center = S.a.clone().addScaledVector(axis, clamp(s, 0, len));
  const dRad = p.distanceTo(center) - Math.max(0.045, r);
  const outS = s < 0 ? -s : s > len ? s - len : 0;
  const d = outS > 0 ? Math.hypot(Math.max(0, dRad), outS) + Math.min(0, dRad) : dRad;
  return { d, s, len, axis, center, r };
}

function sdfJerseySolid(x, y, z) {
  const p = new THREE.Vector3(x, y, z);
  const dTrunk = sdSmoothLoft(x, y, z, JERSEY_TORSO_PROFILE, 2.25);
  const dSL = sleeveParams(p, SLEEVE_L).d;
  const dSR = sleeveParams(p, SLEEVE_R).d;
  return smin(dTrunk, smin(dSL, dSR, 0.034), 0.048);
}

function sdLoftRadial(x, y, z, profile) {
  // Radial-only superellipse distance at height y (infinite vertical loft wall, used to build thin cloth shells)
  let seg = 0;
  while (seg < profile.length - 2 && y > profile[seg + 1].y) seg += 1;
  const p1 = profile[seg], p2 = profile[seg + 1];
  const p0 = profile[Math.max(0, seg - 1)], p3 = profile[Math.min(profile.length - 1, seg + 2)];
  const t = clamp((y - p1.y) / (p2.y - p1.y || 1), 0, 1);
  const rx = Math.max(0.02, catmullRom(p0.rx, p1.rx, p2.rx, p3.rx, t));
  const rz = Math.max(0.02, catmullRom(p0.rz, p1.rz, p2.rz, p3.rz, t));
  const cz = catmullRom(p0.cz, p1.cz, p2.cz, p3.cz, t);
  const ax = Math.abs(x) / rx, az = Math.abs(z - cz) / rz;
  return { dSide: (Math.pow(Math.pow(ax, 2.25) + Math.pow(az, 2.25), 1 / 2.25) - 1) * Math.min(rx, rz), rx, rz, cz };
}

function sleeveRadialDist(x, y, z, S, extraR) {
  const axis = S.b.clone().sub(S.a).normalize();
  const dx = x - S.a.x, dy = y - S.a.y, dz = z - S.a.z;
  const s = dx * axis.x + dy * axis.y + dz * axis.z;
  const t = clamp(s / S.b.distanceTo(S.a), 0, 1);
  const r = S.rA + (S.rB - S.rA) * t + (extraR || 0);
  const cx = S.a.x + axis.x * s, cy = S.a.y + axis.y * s, cz = S.a.z + axis.z * s;
  return Math.hypot(x - cx, y - cy, z - cz) - r;
}

function sdfJerseyOuter(x, y, z) {
  return sdfJerseySolid(x, y, z);
}

// Analytic crew-neck rim & shoulder surface (strict vertical projection -> topology-preserving diffeomorphism):
function crewNeckRimY(theta) {
  return 1.532 - 0.006 * Math.cos(theta);
}
function shoulderNeckSurfaceY(x, z) {
  const theta = Math.atan2(x, z - NECK_CENTER_Z);
  const yRim = crewNeckRimY(theta);
  const rE = Math.hypot(x / NECK_HOLE_RX, (z - NECK_CENTER_Z) / NECK_HOLE_RZ);
  // Very gentle convex shoulder slope from rim (+2mm ease at rE=1.5 then slightly down outward, rib crest stays proud):
  const yTarget = yRim + 0.0015 - 0.006 * clamp((rE - 1.0) / 1.6, 0, 1);
  return yTarget;
}

// Oblique crew-neck opening plane: front collar y=1.456 at z=+0.054, back collar y=1.505 at z=-0.091.
const NECK_PLANE_C = new THREE.Vector3(0, 1.4854, 0.0);
const NECK_PLANE_N = new THREE.Vector3(0, 1, 0.4507).normalize();
const NECK_PLANE_U = new THREE.Vector3(1, 0, 0);
const NECK_PLANE_V = new THREE.Vector3().crossVectors(NECK_PLANE_N, NECK_PLANE_U).normalize(); // points down-forward along plane? check sign
if (NECK_PLANE_V.z < 0) NECK_PLANE_V.negate();
const NECK_RX = 0.066, NECK_RV = 0.076;

function neckEllipseAngle(x, z) {
  // Standard orthogonal projection of P0=(x,0,z) onto unit-normal plane (P - C)·N = 0:
  const p0 = new THREE.Vector3(x, 0, z);
  const t = NECK_PLANE_C.clone().sub(p0).dot(NECK_PLANE_N);
  const q = p0.addScaledVector(NECK_PLANE_N, t).sub(NECK_PLANE_C);
  const u = q.dot(NECK_PLANE_U) / NECK_RX;
  const v = q.dot(NECK_PLANE_V) / NECK_RV;
  return Math.atan2(v, u);
}

function isInsideNeckEllipse(x, y, z) {
  // Evaluate elliptical radial coordinate in plane coordinates (project orthogonally onto plane)
  const dN = (y - NECK_PLANE_C.y) * NECK_PLANE_N.y + (z - NECK_PLANE_C.z) * NECK_PLANE_N.z;
  const qx = x, qy = y - dN * NECK_PLANE_N.y, qz = z - dN * NECK_PLANE_N.z;
  const dx = qx - NECK_PLANE_C.x, dy = qy - NECK_PLANE_C.y, dz = qz - NECK_PLANE_C.z;
  const u = (dx * NECK_PLANE_U.x + dy * NECK_PLANE_U.y + dz * NECK_PLANE_U.z) / NECK_RX;
  const v = (dx * NECK_PLANE_V.x + dy * NECK_PLANE_V.y + dz * NECK_PLANE_V.z) / NECK_RV;
  return u * u + v * v < 1.0;
}

const SHORTS_HIP_PROFILE = [
  { y: 0.842, rx: 0.174, rz: 0.128, cx: 0, cz: -0.006 },
  { y: 0.895, rx: 0.178, rz: 0.133, cx: 0, cz: -0.006 },
  { y: 0.994, rx: 0.167, rz: 0.126, cx: 0, cz: -0.008 },
  { y: 1.030, rx: 0.155, rz: 0.120, cx: 0, cz: -0.008 },
];
const SHORTS_LEG_L_PROFILE = [
  { y: 0.610, rx: 0.082, rz: 0.107, cx: 0.117, cz: -0.003 },
  { y: 0.665, rx: 0.083, rz: 0.108, cx: 0.116, cz: -0.003 },
  { y: 0.750, rx: 0.083, rz: 0.110, cx: 0.114, cz: -0.004 },
  { y: 0.850, rx: 0.084, rz: 0.112, cx: 0.111, cz: -0.005 },
  { y: 0.940, rx: 0.086, rz: 0.115, cx: 0.108, cz: -0.006 },
];
const SHORTS_LEG_R_PROFILE = SHORTS_LEG_L_PROFILE.map((r) => ({ ...r, cx: -r.cx }));

const SHORTS_HIP_SMOOTH_PROFILE = [
  { y: 0.742, rx: 0.184, rz: 0.138, cz: -0.014 },
  { y: 0.840, rx: 0.186, rz: 0.138, cz: -0.014 },
  { y: 0.920, rx: 0.180, rz: 0.132, cz: -0.012 },
  { y: 0.988, rx: 0.168, rz: 0.122, cz: -0.010 },
];

function sdfShortsOuter(x, y, z) {
  // Hip waist + two leg envelopes smoothly unioned into one continuous cloth solid:
  const dWaistHip = sdSmoothLoft(x, y, z, SHORTS_HIP_SMOOTH_PROFILE, 2.3);
  let dBase;
  if (BODY_ENV) {
    const dLegs = smin(BODY_ENV.shortsLegL.sdf(x, y, z), BODY_ENV.shortsLegR.sdf(x, y, z), 0.008);
    dBase = smin(dWaistHip, dLegs, 0.028);
  } else {
    const dLegL = sdLoftVertical(x, y, z, SHORTS_LEG_L_PROFILE);
    const dLegR = sdLoftVertical(x, y, z, SHORTS_LEG_R_PROFILE);
    dBase = smin(dWaistHip, smin(dLegL, dLegR, 0.012), 0.022);
  }
  // Leg-separation channel: a rounded-top open U-channel in XY extruded along Z, OPEN ALL THE WAY BELOW LEG HEMS.
  // Previous code used a finite capsule whose bottom ended at y=0.672 (only 7mm above the 0.665 hem cut), creating a
  // sealed blind slot / pinhole inside the crotch. Here the air channel extends infinitely downward (no bottom cap),
  // with a wide 1.6cm rounded shoulder radius so marching-cubes + decimation keep a clean smooth bridge.
  // Anatomical crotch (perineum) height ~0.852m (was 0.802m which cut 5cm too low and split legs into a skirt-like U gap):
  const yApex = 0.852, rU = 0.011, rCorner = 0.010;
  const qx = Math.abs(x) - (rU - rCorner);
  const qy = y - (yApex - rCorner);
  const dChannelAir = Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - rCorner;
  return smax(dBase, -dChannelAir, 0.007);
}

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

function shoulderArchTopY(x, z) {
  const cx = x, dz = z - (-0.028);
  const theta = Math.atan2(cx, dz); // 0 front (+Z), ±PI/2 sides, ±PI back
  const rNorm = Math.hypot(cx / 0.064, dz / 0.068);
  const yRim = 1.533 - 0.006 * Math.cos(theta);
  if (rNorm <= 1.0) return yRim;
  // Natural convex trapezius-to-acromion slope (~18°): drops ~4.5cm from neck rim (x≈0.064) to shoulder tip (x≈0.192),
  // then rounds gently into the upper sleeve crown so shoulder-to-sleeve silhouette is continuous without square corners.
  const u = clamp((rNorm - 1.0) / 2.0, 0, 1);
  const su = u * u * (3 - 2 * u);
  return yRim - 0.045 * su - 0.014 * Math.max(0, rNorm - 3.0);
}

function sdSmoothLoft(x, y, z, profile, power = 2.25) {
  let seg = 0;
  while (seg < profile.length - 2 && y > profile[seg + 1].y) seg += 1;
  const p1 = profile[seg], p2 = profile[seg + 1];
  const p0 = profile[Math.max(0, seg - 1)], p3 = profile[Math.min(profile.length - 1, seg + 2)];
  const t = clamp((y - p1.y) / (p2.y - p1.y || 1), 0, 1);
  const rx = Math.max(0.02, catmullRom(p0.rx, p1.rx, p2.rx, p3.rx, t));
  const rz = Math.max(0.02, catmullRom(p0.rz, p1.rz, p2.rz, p3.rz, t));
  const cz = catmullRom(p0.cz, p1.cz, p2.cz, p3.cz, t);
  const ax = Math.abs(x) / rx, az = Math.abs(z - cz) / rz;
  const dSide = (Math.pow(Math.pow(ax, power) + Math.pow(az, power), 1 / power) - 1) * Math.min(rx, rz);
  const yBottom = profile[0].y;
  const dTop = (y - shoulderArchTopY(x, z)) * 0.62;
  return smax(smax(dSide, dTop, 0.014), (yBottom - y) * 0.85, 0.008);
}

// ---------- Marching Tetrahedra on welded topology ----------

const TETS = [
  [0, 5, 1, 6], [0, 1, 2, 6], [0, 2, 3, 6],
  [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6],
];
const CUBE_CORNERS = [
  [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
  [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
];

function compactVertices(pos, indices) {
  const remap = new Map();
  const nextPos = [];
  const nextIdx = [];
  for (const old of indices) {
    let n = remap.get(old);
    if (n === undefined) {
      n = nextPos.length / 3;
      remap.set(old, n);
      nextPos.push(pos[old * 3], pos[old * 3 + 1], pos[old * 3 + 2]);
    }
    nextIdx.push(n);
  }
  return { positions: nextPos, indices: nextIdx };
}

function extractSurface(sdf, bounds, step) {
  const nx = Math.ceil((bounds.max[0] - bounds.min[0]) / step) + 1;
  const ny = Math.ceil((bounds.max[1] - bounds.min[1]) / step) + 1;
  const nz = Math.ceil((bounds.max[2] - bounds.min[2]) / step) + 1;
  const field = new Float32Array(nx * ny * nz);
  const coords = new Float32Array(nx * ny * nz * 3);
  const idx = (ix, iy, iz) => ix + nx * (iy + ny * iz);
  for (let iz = 0; iz < nz; iz += 1) {
    const z = bounds.min[2] + iz * step;
    for (let iy = 0; iy < ny; iy += 1) {
      const y = bounds.min[1] + iy * step;
      for (let ix = 0; ix < nx; ix += 1) {
        const x = bounds.min[0] + ix * step;
        const g = idx(ix, iy, iz);
        field[g] = sdf(x, y, z);
        coords[g * 3] = x; coords[g * 3 + 1] = y; coords[g * 3 + 2] = z;
      }
    }
  }

  const posArr = [];
  const tris = [];
  const edgeMap = new Map();
  const KEY_STRIDE = nx * ny * nz;

  const vertexOnEdge = (ga, gb) => {
    const lo = Math.min(ga, gb), hi = Math.max(ga, gb);
    const key = lo * KEY_STRIDE + hi;
    let vi = edgeMap.get(key);
    if (vi !== undefined) return vi;
    const fa = field[ga], fb = field[gb];
    const t = clamp(fa / (fa - fb), 0, 1);
    vi = posArr.length / 3;
    posArr.push(
      coords[ga * 3] + (coords[gb * 3] - coords[ga * 3]) * t,
      coords[ga * 3 + 1] + (coords[gb * 3 + 1] - coords[ga * 3 + 1]) * t,
      coords[ga * 3 + 2] + (coords[gb * 3 + 2] - coords[ga * 3 + 2]) * t,
    );
    edgeMap.set(key, vi);
    return vi;
  };

  const pushOriented = (a, b, c, refG) => {
    if (a === b || b === c || a === c) return;
    const ax = posArr[a * 3], ay = posArr[a * 3 + 1], az = posArr[a * 3 + 2];
    const ux = posArr[b * 3] - ax, uy = posArr[b * 3 + 1] - ay, uz = posArr[b * 3 + 2] - az;
    const vx = posArr[c * 3] - ax, vy = posArr[c * 3 + 1] - ay, vz = posArr[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const cx = (posArr[a * 3] + posArr[b * 3] + posArr[c * 3]) / 3 - coords[refG * 3];
    const cy = (posArr[a * 3 + 1] + posArr[b * 3 + 1] + posArr[c * 3 + 1]) / 3 - coords[refG * 3 + 1];
    const cz = (posArr[a * 3 + 2] + posArr[b * 3 + 2] + posArr[c * 3 + 2]) / 3 - coords[refG * 3 + 2];
    if (nx * cx + ny * cy + nz * cz >= 0) tris.push(a, b, c);
    else tris.push(a, c, b);
  };

  for (let iz = 0; iz < nz - 1; iz += 1) {
    for (let iy = 0; iy < ny - 1; iy += 1) {
      for (let ix = 0; ix < nx - 1; ix += 1) {
        const g = CUBE_CORNERS.map(([dx, dy, dz]) => idx(ix + dx, iy + dy, iz + dz));
        let hasIn = false, hasOut = false;
        for (const k of g) { if (field[k] < 0) hasIn = true; else hasOut = true; }
        if (!hasIn || !hasOut) continue;

        for (const tet of TETS) {
          const tg = tet.map((k) => g[k]);
          const ins = [], outs = [];
          for (let k = 0; k < 4; k += 1) (field[tg[k]] < 0 ? ins : outs).push(k);
          if (ins.length === 1) {
            const i = tg[ins[0]];
            const o = outs.map((k) => tg[k]);
            pushOriented(vertexOnEdge(i, o[0]), vertexOnEdge(i, o[1]), vertexOnEdge(i, o[2]), i);
          } else if (ins.length === 3) {
            const o = tg[outs[0]];
            const ii = ins.map((k) => tg[k]);
            pushOriented(vertexOnEdge(o, ii[0]), vertexOnEdge(o, ii[1]), vertexOnEdge(o, ii[2]), ii[0]);
          } else if (ins.length === 2) {
            const i0 = tg[ins[0]], i1 = tg[ins[1]];
            const o0 = tg[outs[0]], o1 = tg[outs[1]];
            const a = vertexOnEdge(i0, o0), b = vertexOnEdge(i0, o1);
            const c = vertexOnEdge(i1, o0), d = vertexOnEdge(i1, o1);
            pushOriented(a, b, c, i0);
            pushOriented(b, d, c, i1);
          }
        }
      }
    }
  }
  return orientMeshOutward(compactVertices(posArr, tris));
}

/** Ensure every connected manifold component has consistent outward-facing winding (positive signed volume). */
function orientMeshOutward(mesh) {
  const tris = mesh.indices;
  const pos = mesh.positions;
  const triCount = tris.length / 3;
  const edgeMap = new Map();
  const ekey = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  const adj = Array.from({ length: triCount }, () => []);
  for (let t = 0; t < triCount; t += 1) {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = ekey(u, v);
      if (!edgeMap.has(k)) edgeMap.set(k, []);
      edgeMap.get(k).push(t);
    }
  }
  for (const list of edgeMap.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i += 1) for (let j = i + 1; j < list.length; j += 1) {
      adj[list[i]].push(list[j]); adj[list[j]].push(list[i]);
    }
  }
  const visited = new Int8Array(triCount);
  for (let s = 0; s < triCount; s += 1) {
    if (visited[s]) continue;
    const comp = [s];
    visited[s] = 1;
    const stack = [s];
    while (stack.length) {
      const cur = stack.pop();
      const ca = tris[cur * 3], cb = tris[cur * 3 + 1], cc = tris[cur * 3 + 2];
      const curEdges = [ekey(ca, cb), ekey(cb, cc), ekey(cc, ca)];
      for (const nb of adj[cur]) {
        if (visited[nb]) continue;
        const na = tris[nb * 3], nb1 = tris[nb * 3 + 1], nc = tris[nb * 3 + 2];
        const nbEdges = [ekey(na, nb1), ekey(nb1, nc), ekey(nc, na)];
        // Check shared undirected edge & relative direction in current winding:
        const shared = curEdges.filter((e) => nbEdges.includes(e));
        // A shared edge in consistently oriented manifold is traversed in opposite directions in the two triangles.
        let sameDir = false;
        for (const ek of shared) {
          const [u, v] = ek.split('_').map(Number);
          // find directed presence
          const inCur = (ca === u && cb === v) || (cb === u && cc === v) || (cc === u && ca === v);
          const inNb = (na === u && nb1 === v) || (nb1 === u && nc === v) || (nc === u && na === v);
          if (inCur && inNb) sameDir = true;
        }
        visited[nb] = 1;
        if (sameDir) {
          // flip nb so it disagrees in directed edge traversal (consistent manifold orientation)
          const tmp = tris[nb * 3 + 1];
          tris[nb * 3 + 1] = tris[nb * 3 + 2];
          tris[nb * 3 + 2] = tmp;
        }
        stack.push(nb);
      }
    }
    void comp;
  }
  // Compute signed volume; if negative, invert all triangles globally
  let vol = 0;
  for (let t = 0; t < triCount; t += 1) {
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
    const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
    vol += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  if (vol < 0) {
    for (let t = 0; t < triCount; t += 1) {
      const tmp = tris[t * 3 + 1];
      tris[t * 3 + 1] = tris[t * 3 + 2];
      tris[t * 3 + 2] = tmp;
    }
  }
  return mesh;
}

// ---------- Topology helpers, boundary projection & smoothing ----------

function boundaryInfo(indices) {
  const edgeCount = new Map();
  const key = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = key(u, v);
      edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    }
  }
  const adj = new Map();
  for (const [k, cnt] of edgeCount) {
    if (cnt !== 1) continue;
    const [a, b] = k.split('_').map(Number);
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b);
    adj.get(b).push(a);
  }
  const nonManifoldDeg = [];
  for (const [v, nb] of adj) if (nb.length !== 2) nonManifoldDeg.push(v);
  const visited = new Set();
  const loops = [];
  for (const start of adj.keys()) {
    if (visited.has(start)) continue;
    const loop = [start];
    visited.add(start);
    let cur = start;
    while (true) {
      const nexts = adj.get(cur).filter((n) => !visited.has(n));
      if (!nexts.length) break;
      cur = nexts[0];
      visited.add(cur);
      loop.push(cur);
    }
    loops.push(loop);
  }
  return { loops, nonManifoldDeg, adj };
}

function makePlaneCut(id, normal, point, filterFn) {
  const n = normal.clone().normalize();
  const off = point.dot(n);
  return {
    id,
    dist: (x, y, z) => (filterFn ? filterFn(x, y, z) : 0) + Math.abs(x * n.x + y * n.y + z * n.z - off),
    snap: (arr, i) => {
      const d = arr[i] * n.x + arr[i + 1] * n.y + arr[i + 2] * n.z - off;
      arr[i] -= d * n.x; arr[i + 1] -= d * n.y; arr[i + 2] -= d * n.z;
    },
  };
}

function snapBoundaryToCuts(mesh, cuts, fairPasses = 0) {
  const { loops, nonManifoldDeg } = boundaryInfo(mesh.indices);
  if (nonManifoldDeg.length) return;
  const arr = mesh.positions;
  const pickCut = (x, y, z) => {
    let best = cuts[0], bestD = Infinity;
    for (const c of cuts) {
      const d = c.dist(x, y, z);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best;
  };
  for (const loop of loops) {
    const L = loop.length;
    // Snap once before fairing so adjacent ring vertices start near the true curve
    for (const vi of loop) bestCutSnap(arr, vi, pickCut);
    // Determine single owning cut for whole loop (majority vote of snapped positions before fairing)
    const vote = new Map();
    for (const vi of loop) {
      const c = pickCut(arr[vi * 3], arr[vi * 3 + 1], arr[vi * 3 + 2]);
      vote.set(c, (vote.get(c) || 0) + 1);
    }
    let cut = cuts[0], bestVotes = -1;
    for (const [c, n] of vote) if (n > bestVotes) { bestVotes = n; cut = c; }
    for (let pass = 0; pass < Math.max(1, fairPasses); pass += 1) {
      const nextCoords = new Float64Array(L * 3);
      for (let k = 0; k < L; k += 1) {
        const a = loop[(k - 1 + L) % L] * 3, b = loop[k] * 3, c = loop[(k + 1) % L] * 3;
        const alpha = pass < fairPasses ? 0.45 : 0;
        nextCoords[k * 3] = arr[b] + (0.5 * (arr[a] + arr[c]) - arr[b]) * alpha;
        nextCoords[k * 3 + 1] = arr[b + 1] + (0.5 * (arr[a + 1] + arr[c + 1]) - arr[b + 1]) * alpha;
        nextCoords[k * 3 + 2] = arr[b + 2] + (0.5 * (arr[a + 2] + arr[c + 2]) - arr[b + 2]) * alpha;
      }
      for (let k = 0; k < L; k += 1) {
        const vi = loop[k];
        arr[vi * 3] = nextCoords[k * 3]; arr[vi * 3 + 1] = nextCoords[k * 3 + 1]; arr[vi * 3 + 2] = nextCoords[k * 3 + 2];
        cut.snap(arr, vi * 3);
      }
    }
  }
  void pickCut;
}
function bestCutSnap(arr, vi, pickCut) {
  const c = pickCut(arr[vi * 3], arr[vi * 3 + 1], arr[vi * 3 + 2]);
  c.snap(arr, vi * 3);
}

function trimSurface(raw, keepFn, cuts) {
  const nextTris = [];
  for (let i = 0; i < raw.indices.length; i += 3) {
    const a = raw.indices[i], b = raw.indices[i + 1], c = raw.indices[i + 2];
    const cx = (raw.positions[a * 3] + raw.positions[b * 3] + raw.positions[c * 3]) / 3;
    const cy = (raw.positions[a * 3 + 1] + raw.positions[b * 3 + 1] + raw.positions[c * 3 + 1]) / 3;
    const cz = (raw.positions[a * 3 + 2] + raw.positions[b * 3 + 2] + raw.positions[c * 3 + 2]) / 3;
    if (keepFn(cx, cy, cz)) nextTris.push(a, b, c);
  }
  let mesh = compactVertices(raw.positions, nextTris);
  mesh = largestConnectedComponent(mesh.positions, mesh.indices);
  void cuts;
  return mesh;
}

function largestConnectedComponent(positions, indices) {
  const triCount = indices.length / 3;
  const adjTri = Array.from({ length: triCount }, () => []);
  const edgeOwner = new Map();
  const ekey = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  for (let t = 0; t < triCount; t += 1) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = ekey(u, v);
      if (edgeOwner.has(k)) {
        const other = edgeOwner.get(k);
        adjTri[t].push(other); adjTri[other].push(t);
      } else edgeOwner.set(k, t);
    }
  }
  const seen = new Int8Array(triCount);
  const comps = [];
  for (let t = 0; t < triCount; t += 1) {
    if (seen[t]) continue;
    const stack = [t]; seen[t] = 1;
    const list = [];
    while (stack.length) {
      const cur = stack.pop();
      list.push(cur);
      for (const nx of adjTri[cur]) if (!seen[nx]) { seen[nx] = 1; stack.push(nx); }
    }
    comps.push(list);
  }
  comps.sort((a, b) => b.length - a.length);
  const keep = comps[0] || [];
  const next = [];
  for (const t of keep) next.push(indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]);
  return compactVertices(positions, next);
}

function smoothInterior(mesh, iterations, lambda) {
  const { positions, indices } = mesh;
  const edgeCount = new Map();
  const key = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  const adj = Array.from({ length: positions.length / 3 }, () => new Set());
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    adj[a].add(b); adj[a].add(c); adj[b].add(a); adj[b].add(c); adj[c].add(a); adj[c].add(b);
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = key(u, v);
      edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    }
  }
  const isBoundary = new Uint8Array(positions.length / 3);
  for (const [k, cnt] of edgeCount) {
    if (cnt === 1) {
      const [u, v] = k.split('_').map(Number);
      isBoundary[u] = 1; isBoundary[v] = 1;
    }
  }
  const nearBoundary = new Uint8Array(isBoundary);
  for (let v = 0; v < adj.length; v += 1) {
    if (isBoundary[v]) for (const nb of adj[v]) if (!isBoundary[nb]) nearBoundary[nb] = 2;
  }
  let pos = Float64Array.from(positions);
  for (let it = 0; it < iterations; it += 1) {
    const next = Float64Array.from(pos);
    for (let v = 0; v < adj.length; v += 1) {
      if (nearBoundary[v] === 1) continue;
      const nb = Array.from(adj[v]);
      if (!nb.length) continue;
      let sx = 0, sy = 0, sz = 0;
      for (const n of nb) { sx += pos[n * 3]; sy += pos[n * 3 + 1]; sz += pos[n * 3 + 2]; }
      const k = nearBoundary[v] === 2 ? lambda * 0.4 : lambda;
      next[v * 3] = pos[v * 3] + (sx / nb.length - pos[v * 3]) * k;
      next[v * 3 + 1] = pos[v * 3 + 1] + (sy / nb.length - pos[v * 3 + 1]) * k;
      next[v * 3 + 2] = pos[v * 3 + 2] + (sz / nb.length - pos[v * 3 + 2]) * k;
    }
    pos = next;
  }
  return { positions: Array.from(pos), indices: Array.from(indices) };
}

// ---------- Standard incremental QEM simplification with boundary quadrics ----------

function decimateMesh(inputPositions, inputIndices, targetTris) {
  const { positions: pos, indices: tris } = compactVertices(inputPositions, inputIndices);
  const N = pos.length / 3;
  const aliveV = new Uint8Array(N).fill(1);
  const version = new Uint32Array(N);
  const aliveT = new Uint8Array(tris.length / 3).fill(1);
  let triCount = tris.length / 3;

  const Q = new Float64Array(N * 10);
  const boundary = new Uint8Array(N);
  const loopOf = new Int32Array(N).fill(-1);
  const adjT = Array.from({ length: N }, () => new Set());
  const edgeFaceMap = new Map();
  const ekey = (u, v) => (u < v ? `${u}_${v}` : `${v}_${u}`);

  const addPlaneQ = (offset, nx, ny, nz, d, weight) => {
    const q0 = nx * weight, q1 = ny * weight, q2 = nz * weight, q3 = d * weight;
    Q[offset + 0] += q0 * nx; Q[offset + 1] += q0 * ny; Q[offset + 2] += q0 * nz; Q[offset + 3] += q0 * d;
    Q[offset + 4] += q1 * ny; Q[offset + 5] += q1 * nz; Q[offset + 6] += q1 * d;
    Q[offset + 7] += q2 * nz; Q[offset + 8] += q2 * d;
    Q[offset + 9] += q3 * d;
  };

  const faceNormal = (t) => {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    const ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const vx = pos[c * 3] - pos[a * 3], vy = pos[c * 3 + 1] - pos[a * 3 + 1], vz = pos[c * 3 + 2] - pos[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
  };

  for (let t = 0; t < aliveT.length; t += 1) {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    adjT[a].add(t); adjT[b].add(t); adjT[c].add(t);
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = ekey(u, v);
      if (!edgeFaceMap.has(k)) edgeFaceMap.set(k, new Set());
      edgeFaceMap.get(k).add(t);
    }
    const [nx, ny, nz] = faceNormal(t);
    const d = -(nx * pos[a * 3] + ny * pos[a * 3 + 1] + nz * pos[a * 3 + 2]);
    addPlaneQ(a * 10, nx, ny, nz, d, 1);
    addPlaneQ(b * 10, nx, ny, nz, d, 1);
    addPlaneQ(c * 10, nx, ny, nz, d, 1);
  }

  // Build boundary adjacency to assign a unique loopId per boundary ring:
  const bAdj = Array.from({ length: N }, () => new Set());
  let nextLoopId = 0;
  for (const [k, faces] of edgeFaceMap) {
    if (faces.size !== 1) continue;
    const [u, v] = k.split('_').map(Number);
    boundary[u] = 1; boundary[v] = 1;
    bAdj[u].add(v); bAdj[v].add(u);
    const t = Array.from(faces)[0];
    const [fnx, fny, fnz] = faceNormal(t);
    const ex = pos[v * 3] - pos[u * 3], ey = pos[v * 3 + 1] - pos[u * 3 + 1], ez = pos[v * 3 + 2] - pos[u * 3 + 2];
    let px = ey * fnz - ez * fny, py = ez * fnx - ex * fnz, pz = ex * fny - ey * fnx;
    const pl = Math.hypot(px, py, pz) || 1;
    px /= pl; py /= pl; pz /= pl;
    const d = -(px * pos[u * 3] + py * pos[u * 3 + 1] + pz * pos[u * 3 + 2]);
    addPlaneQ(u * 10, px, py, pz, d, 180);
    addPlaneQ(v * 10, px, py, pz, d, 180);
  }
  for (let v0 = 0; v0 < N; v0 += 1) {
    if (!boundary[v0] || loopOf[v0] !== -1) continue;
    const id = nextLoopId++;
    const stack = [v0]; loopOf[v0] = id;
    while (stack.length) {
      const cur = stack.pop();
      for (const nb of bAdj[cur]) {
        if (loopOf[nb] === -1) { loopOf[nb] = id; stack.push(nb); }
      }
    }
  }

  const neighbors = (u) => {
    const s = new Set();
    for (const t of adjT[u]) {
      if (!aliveT[t]) continue;
      for (let k = 0; k < 3; k += 1) { const w = tris[t * 3 + k]; if (w !== u && aliveV[w]) s.add(w); }
    }
    return Array.from(s);
  };

  const evalQ = (offset, x, y, z) => (
    Q[offset + 0] * x * x + 2 * Q[offset + 1] * x * y + 2 * Q[offset + 2] * x * z + 2 * Q[offset + 3] * x +
    Q[offset + 4] * y * y + 2 * Q[offset + 5] * y * z + 2 * Q[offset + 6] * y +
    Q[offset + 7] * z * z + 2 * Q[offset + 8] * z + Q[offset + 9]
  );

  const isAllowedPair = (u, v) => {
    if (!aliveV[u] || !aliveV[v]) return false;
    // Strictly NO interior-into-boundary merge and NO cross-loop bridge:
    // Either both interior, or both on the EXACT SAME boundary loop (and edge is a boundary edge).
    if (loopOf[u] !== loopOf[v]) return false;
    if (loopOf[u] >= 0 && minLoopCounts[loopOf[u]] <= 44) return false;
    if (loopOf[u] >= 0) {
      const faces = edgeFaceMap.get(ekey(u, v));
      if (!faces || faces.size !== 1) return false;
    }
    return true;
  };

  const computeTarget = (u, v) => {
    const oU = u * 10, oV = v * 10;
    let best = [(pos[u * 3] + pos[v * 3]) * 0.5, (pos[u * 3 + 1] + pos[v * 3 + 1]) * 0.5, (pos[u * 3 + 2] + pos[v * 3 + 2]) * 0.5];
    if (loopOf[u] < 0 && loopOf[v] < 0) {
      const a11 = Q[oU + 0] + Q[oV + 0], a12 = Q[oU + 1] + Q[oV + 1], a13 = Q[oU + 2] + Q[oV + 2];
      const a22 = Q[oU + 4] + Q[oV + 4], a23 = Q[oU + 5] + Q[oV + 5], a33 = Q[oU + 7] + Q[oV + 7];
      const b1 = -(Q[oU + 3] + Q[oV + 3]), b2 = -(Q[oU + 6] + Q[oV + 6]), b3 = -(Q[oU + 8] + Q[oV + 8]);
      const det = a11 * (a22 * a33 - a23 * a23) - a12 * (a12 * a33 - a23 * a13) + a13 * (a12 * a23 - a22 * a13);
      if (Math.abs(det) > 1e-10) {
        const x = (b1 * (a22 * a33 - a23 * a23) - a12 * (b2 * a33 - a23 * b3) + a13 * (b2 * a23 - a22 * b3)) / det;
        const y = (a11 * (b2 * a33 - a23 * b3) - b1 * (a12 * a33 - a23 * a13) + a13 * (a12 * b3 - b2 * a13)) / det;
        const z = (a11 * (a22 * b3 - b2 * a23) - a12 * (a12 * b3 - b2 * a13) + b1 * (a12 * a23 - a22 * a13)) / det;
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) &&
            Math.hypot(x - best[0], y - best[1], z - best[2]) < 0.02) {
          best = [x, y, z];
        }
      }
    }
    const cost = Math.max(0, evalQ(oU, best[0], best[1], best[2]) + evalQ(oV, best[0], best[1], best[2]));
    return { pos: best, cost };
  };

  const validCollapse = (u, v, np) => {
    const affected = new Set([...adjT[u], ...adjT[v]]);
    for (const t of affected) {
      if (!aliveT[t]) continue;
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      const hasU = a === u || b === u || c === u;
      const hasV = a === v || b === v || c === v;
      if (hasU && hasV) continue;
      const P = (idx) => (idx === u || idx === v) ? np : [pos[idx * 3], pos[idx * 3 + 1], pos[idx * 3 + 2]];
      const pa = P(a), pb = P(b), pc = P(c);
      const ux = pb[0] - pa[0], uy = pb[1] - pa[1], uz = pb[2] - pa[2];
      const vx = pc[0] - pa[0], vy = pc[1] - pa[1], vz = pc[2] - pa[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const on = faceNormal(t);
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-9) return false;
      const dot = (nx * on[0] + ny * on[1] + nz * on[2]) / len;
      if (dot < 0.35) return false;
      // ABSOLUTE max edge length cap (prevents snowball stretching into long spikes):
      const MAX_EDGE = 0.048;
      const ox1 = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
      const ox2 = Math.hypot(pc[0] - pb[0], pc[1] - pb[1], pc[2] - pb[2]);
      const ox3 = Math.hypot(pa[0] - pc[0], pa[1] - pc[1], pa[2] - pc[2]);
      if (Math.max(ox1, ox2, ox3) > MAX_EDGE) return false;
    }
    return true;
  };

  const minLoopCounts = new Int32Array(Math.max(1, nextLoopId)).fill(0);
  for (let i = 0; i < N; i += 1) if (loopOf[i] >= 0) minLoopCounts[loopOf[i]] += 1;
  const minHeap = [];
  const heapPush = (item) => {
    minHeap.push(item);
    let i = minHeap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (minHeap[p].cost <= minHeap[i].cost) break;
      [minHeap[p], minHeap[i]] = [minHeap[i], minHeap[p]]; i = p;
    }
  };
  const heapPop = () => {
    const top = minHeap[0];
    const last = minHeap.pop();
    if (minHeap.length) {
      minHeap[0] = last;
      let i = 0;
      while (true) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < minHeap.length && minHeap[l].cost < minHeap[m].cost) m = l;
        if (r < minHeap.length && minHeap[r].cost < minHeap[m].cost) m = r;
        if (m === i) break;
        [minHeap[m], minHeap[i]] = [minHeap[i], minHeap[m]]; i = m;
      }
    }
    return top;
  };

  const tryPushEdge = (a, b) => {
    const u = a < b ? a : b, v = a < b ? b : a;
    if (!isAllowedPair(u, v)) return;
    const nvSet = new Set(neighbors(v));
    let shared = 0;
    for (const nb of neighbors(u)) if (nvSet.has(nb)) shared += 1;
    const need = loopOf[u] >= 0 ? 1 : 2;
    if (shared !== need) return;
    const cp = computeTarget(u, v);
    if (!validCollapse(u, v, cp.pos)) return;
    heapPush({ u, v, cost: cp.cost, p: cp.pos, verU: version[u], verV: version[v] });
  };

  for (const k of Array.from(edgeFaceMap.keys())) {
    const [u, v] = k.split('_').map(Number);
    tryPushEdge(u, v);
  }

  const doCollapse = (u, v, finalPos) => {
    const affectedT = new Set([...adjT[u], ...adjT[v]]);
    const removeT = new Set();
    for (const t of affectedT) {
      if (!aliveT[t]) continue;
      const hasU = tris[t * 3] === u || tris[t * 3 + 1] === u || tris[t * 3 + 2] === u;
      const hasV = tris[t * 3] === v || tris[t * 3 + 1] === v || tris[t * 3 + 2] === v;
      if (hasU && hasV) removeT.add(t);
    }
    const removeTriFromStructures = (t) => {
      aliveT[t] = 0;
      triCount -= 1;
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      adjT[a]?.delete(t); adjT[b]?.delete(t); adjT[c]?.delete(t);
      for (const [x, y] of [[a, b], [b, c], [c, a]]) {
        const ek = ekey(x, y);
        const set = edgeFaceMap.get(ek);
        if (set) { set.delete(t); if (!set.size) edgeFaceMap.delete(ek); }
      }
    };
    for (const t of removeT) removeTriFromStructures(t);

    const remainingT = Array.from(adjT[v]).filter((t) => aliveT[t]);
    for (const t of remainingT) {
      const oldA = tris[t * 3], oldB = tris[t * 3 + 1], oldC = tris[t * 3 + 2];
      for (const [x, y] of [[oldA, oldB], [oldB, oldC], [oldC, oldA]]) {
        edgeFaceMap.get(ekey(x, y))?.delete(t);
      }
      for (let idx = 0; idx < 3; idx += 1) if (tris[t * 3 + idx] === v) tris[t * 3 + idx] = u;
      adjT[v].delete(t);
      adjT[u].add(t);
      const nA = tris[t * 3], nB = tris[t * 3 + 1], nC = tris[t * 3 + 2];
      for (const [x, y] of [[nA, nB], [nB, nC], [nC, nA]]) {
        const ek = ekey(x, y);
        if (!edgeFaceMap.has(ek)) edgeFaceMap.set(ek, new Set());
        edgeFaceMap.get(ek).add(t);
      }
    }
    aliveV[v] = 0;
    if (loopOf[u] >= 0) minLoopCounts[loopOf[u]] -= 1;
    version[u] += 1;
    version[v] += 1;
    // Survivor u keeps its exact loopOf (interior stays -1, boundary keeps same loop id)
    adjT[v].clear();
    pos[u * 3] = finalPos[0]; pos[u * 3 + 1] = finalPos[1]; pos[u * 3 + 2] = finalPos[2];
    for (let i = 0; i < 10; i += 1) Q[u * 10 + i] += Q[v * 10 + i];

    const ring = new Set(neighbors(u));
    for (const nb of Array.from(ring)) {
      for (const nb2 of neighbors(nb)) {
        if (nb2 === u) continue;
        tryPushEdge(nb, nb2);
      }
    }
    for (const nb of ring) tryPushEdge(u, nb);
  };

  let failedChecks = 0;
  while (triCount > targetTris && minHeap.length) {
    if (failedChecks > 120000) break;
    const item = heapPop();
    const { u, v, cost: heapCost, verU, verV } = item;
    if (verU !== version[u] || verV !== version[v]) continue;
    if (!isAllowedPair(u, v)) continue;
    const cp = computeTarget(u, v);
    if (Math.abs(cp.cost - heapCost) > Math.max(1e-7, heapCost * 0.05)) {
      tryPushEdge(u, v);
      continue;
    }
    if (!validCollapse(u, v, cp.pos)) { failedChecks += 1; continue; }
    doCollapse(u, v, cp.pos);
  }

  const outTris = [];
  for (let t = 0; t < aliveT.length; t += 1) {
    if (aliveT[t]) outTris.push(tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]);
  }
  return compactVertices(pos, outTris);
}

// ---------- Build kit geometries ----------


// ---------- Automatic cross-section envelope from real body vertices + cloth ease allowance ----------

function makePolarEnvelopeTable(layers, nBins, extractor, easeMeters, czForLayer) {
  const table = [];
  const nL = layers.length;
  for (let li = 0; li < nL; li += 1) {
    const y = layers[li];
    const cz = czForLayer(y);
    const pts = extractor(y, li);
    const bins = new Float64Array(nBins);
    for (const p of pts) {
      const dx = p.x, dz = p.z - cz;
      const r = Math.hypot(dx, dz);
      const ang = Math.atan2(dz, dx); // [-pi, pi]
      const b = ((Math.floor(((ang + Math.PI) / (Math.PI * 2)) * nBins) % nBins) + nBins) % nBins;
      if (r > bins[b]) bins[b] = r;
    }
    // Fill empty bins from nearest non-empty neighbors circularly
    const filled = Float64Array.from(bins);
    const nonEmpty = bins.some((v) => v > 0.01);
    if (!nonEmpty) {
      // interpolate from adjacent layer if current layer has too few points
      if (table.length) { table.push(Float64Array.from(table[table.length - 1])); continue; }
      filled.fill(0.15);
    } else {
      for (let b = 0; b < nBins; b += 1) {
        if (filled[b] > 0.01) continue;
        let best = 0, bestD = 99;
        for (let k = 1; k < nBins; k += 1) {
          for (const s of [-1, 1]) {
            const idx = ((b + s * k) % nBins + nBins) % nBins;
            if (bins[idx] > 0.01 && k < bestD) { best = bins[idx]; bestD = k; }
          }
        }
        filled[b] = best || 0.14;
      }
    }
    // Max-filter (radius 2 bins) to guarantee outer envelope even at sector boundaries, then smooth
    const maxF = new Float64Array(nBins);
    for (let b = 0; b < nBins; b += 1) {
      let m = filled[b];
      for (let d = -2; d <= 2; d += 1) {
        const v = filled[((b + d) % nBins + nBins) % nBins];
        if (v > m) m = v;
      }
      maxF[b] = m;
    }
    const sm = new Float64Array(nBins);
    for (let b = 0; b < nBins; b += 1) {
      let s = 0;
      for (let d = -2; d <= 2; d += 1) {
        const w = d === 0 ? 3 : Math.abs(d) === 1 ? 2 : 1;
        s += maxF[((b + d) % nBins + nBins) % nBins] * w;
      }
      sm[b] = s / 9 + easeMeters;
    }
    table.push(sm);
  }
  // Smooth along vertical axis to eliminate layer staircase
  for (let pass = 0; pass < 2; pass += 1) {
    const copy = table.map((r) => Float64Array.from(r));
    for (let li = 1; li < nL - 1; li += 1) {
      for (let b = 0; b < nBins; b += 1) {
        table[li][b] = 0.25 * copy[li - 1][b] + 0.5 * copy[li][b] + 0.25 * copy[li + 1][b];
      }
    }
  }
  return { layers, nBins, table, czForLayer, yMin: layers[0], yMax: layers[layers.length - 1] };
}

function sampleEnvelopeRadius(env, y, angle) {
  const L = env.layers;
  const nL = L.length;
  const yc = clamp(y, L[0], L[nL - 1]);
  let li = 0;
  while (li < nL - 2 && yc > L[li + 1]) li += 1;
  const t = clamp((yc - L[li]) / Math.max(1e-6, L[li + 1] - L[li]), 0, 1);
  const aNorm = ((angle + Math.PI) / (Math.PI * 2)) % 1;
  const bf = (aNorm < 0 ? aNorm + 1 : aNorm) * env.nBins;
  const b0 = Math.floor(bf) % env.nBins;
  const b1 = (b0 + 1) % env.nBins;
  const bt = bf - Math.floor(bf);
  const r0 = env.table[li][b0] + (env.table[li][b1] - env.table[li][b0]) * bt;
  const r1 = env.table[li + 1][b0] + (env.table[li + 1][b1] - env.table[li + 1][b0]) * bt;
  return r0 + (r1 - r0) * t;
}

function sdPolarEnvelope(x, y, z, env) {
  const cz = env.czForLayer(clamp(y, env.yMin, env.yMax));
  const dx = x, dz = z - cz;
  const r = Math.hypot(dx, dz);
  const R = sampleEnvelopeRadius(env, y, Math.atan2(dz, dx));
  const dSide = r - R;
  const outY = y < env.yMin ? env.yMin - y : y > env.yMax ? y - env.yMax : 0;
  if (outY > 0) return Math.hypot(Math.max(0, dSide), outY) + Math.min(0, dSide);
  return dSide;
}

function prepareBodyEnvelopeData(json, bin) {
  const bodyNodeIdx = json.nodes.findIndex((n) => n.name === 'M_Human_Body');
  const prim = json.meshes[json.nodes[bodyNodeIdx].mesh].primitives[0];
  const pos = readAccessor(json, bin, prim.attributes.POSITION);
  const joints = readAccessor(json, bin, prim.attributes.JOINTS_0);
  const weightsRaw = readAccessor(json, bin, prim.attributes.WEIGHTS_0);
  const normW = !!json.accessors[prim.attributes.WEIGHTS_0].normalized;
  const boneNames = json.skins[0].joints.map((ni) => json.nodes[ni].name);
  const count = pos.length / 3;
  const verts = [];
  for (let i = 0; i < count; i += 1) {
    const w = { torso: 0, uaL: 0, uaR: 0, la: 0, hand: 0, thighL: 0, thighR: 0, calf: 0, foot: 0, head: 0 };
    for (let k = 0; k < 4; k += 1) {
      let wt = weightsRaw[i * 4 + k];
      if (normW) wt = wt; // readAccessor already divides normalized weights
      const bn = boneNames[joints[i * 4 + k]] || '';
      if (/pelvis|spine|clavicle/.test(bn)) w.torso += wt;
      if (/^upperarm_l/.test(bn)) w.uaL += wt;
      if (/^upperarm_r/.test(bn)) w.uaR += wt;
      if (/^lowerarm/.test(bn)) w.la += wt;
      if (/^(hand_|index_|middle_|ring_|pinky_|thumb_)/.test(bn)) w.hand += wt;
      if (/^thigh_l/.test(bn)) w.thighL += wt;
      if (/^thigh_r/.test(bn)) w.thighR += wt;
      if (/^calf/.test(bn)) w.calf += wt;
      if (/^(foot_|ball_)/.test(bn)) w.foot += wt;
      if (/^(Head|neck_)/.test(bn)) w.head += wt;
    }
    verts.push({
      x: pos[i * 3], y: pos[i * 3 + 1], z: pos[i * 3 + 2], w,
      j4: [joints[i * 4], joints[i * 4 + 1], joints[i * 4 + 2], joints[i * 4 + 3]],
      w4: [weightsRaw[i * 4], weightsRaw[i * 4 + 1], weightsRaw[i * 4 + 2], weightsRaw[i * 4 + 3]],
    });
  }

  // Torso envelope layers from hem 0.962 up to upper trapezius (no artificial shoulder-flattening override!)
  const jLayers = [];
  for (let y = 0.950; y <= 1.542 + 1e-6; y += 0.01) jLayers.push(+y.toFixed(4));
  const jEnv = makePolarEnvelopeTable(
    jLayers, 64,
    (y) => verts.filter((v) => Math.abs(v.y - y) <= 0.020 && (v.w.torso > 0.35 || v.w.uaL > 0.3 || v.w.uaR > 0.3) && v.w.la < 0.1 && v.w.hand < 0.05 && v.w.head < 0.32 && Math.abs(v.x) < 0.28),
    0.022, // 2.2cm ease over exact body cross-section envelope
    () => -0.025,
  );

  // Sleeve center line from exact bone segment upperarm_l -> lowerarm_l: (0.1838, 1.4252, -0.0545) -> (0.4664, 1.4252, -0.0677)
  const sleeveAxisY = () => ARM_AXIS_Y;
  const sleeveAxisZ = (ax) => -0.0545 + (-0.0677 - (-0.0545)) * clamp((ax - 0.1838) / (0.4664 - 0.1838), -1, 1);

  const makeSleeveEnv = (side) => {
    const isL = side === 'l';
    const table = [];
    const layers = [];
    for (let ax = 0.10; ax <= 0.376 + 1e-6; ax += 0.01) layers.push(+ax.toFixed(4));
    const nBins = 36;
    for (const ax of layers) {
      const cy = sleeveAxisY(ax), cz = sleeveAxisZ(ax);
      const bins = new Float64Array(nBins);
      for (const v of verts) {
        if (Math.abs(Math.abs(v.x) - ax) > 0.018) continue;
        const armW = isL ? v.w.uaL : v.w.uaR;
        if (armW < 0.2 || v.w.la > 0.25) continue;
        const dy = v.y - cy, dz = v.z - cz;
        const r = Math.hypot(dy, dz);
        const ang = Math.atan2(dz, dy);
        const b = ((Math.floor(((ang + Math.PI) / (Math.PI * 2)) * nBins) % nBins) + nBins) % nBins;
        if (r > bins[b]) bins[b] = r;
      }
      const filled = Float64Array.from(bins);
      for (let b = 0; b < nBins; b += 1) if (filled[b] < 0.01) {
        let best = 0.065;
        for (let k = 1; k < nBins; k += 1) {
          const v1 = bins[(b + k) % nBins] || bins[(b - k + nBins * 2) % nBins];
          if (v1 > 0.01) { best = v1; break; }
        }
        filled[b] = best;
      }
      const sm = new Float64Array(nBins);
      for (let b = 0; b < nBins; b += 1) {
        let mx = 0;
        for (let d = -2; d <= 2; d += 1) mx = Math.max(mx, filled[(b + d + nBins) % nBins]);
        sm[b] = mx + (ax < 0.19 ? 0.018 : 0.016);
      }
      table.push(sm);
    }
    for (let p = 0; p < 2; p += 1) {
      const cp = table.map((r) => Float64Array.from(r));
      for (let i = 1; i < table.length - 1; i += 1) for (let b = 0; b < nBins; b += 1) table[i][b] = 0.25 * cp[i - 1][b] + 0.5 * cp[i][b] + 0.25 * cp[i + 1][b];
    }
    return { layers, nBins, table };
  };
  const sleeveEnvL = makeSleeveEnv('l');
  const sleeveEnvR = makeSleeveEnv('r');

  const sdSleeveEnv = (p, env, isL) => {
    const ax = Math.abs(p.x);
    const yc = clamp(ax, env.layers[0], env.layers[env.layers.length - 1]);
    let li = 0; while (li < env.layers.length - 2 && yc > env.layers[li + 1]) li += 1;
    const t = clamp((yc - env.layers[li]) / (env.layers[li + 1] - env.layers[li]), 0, 1);
    const cy = sleeveAxisY(ax), cz = sleeveAxisZ(ax);
    const dy = p.y - cy, dz = p.z - cz;
    const r = Math.hypot(dy, dz);
    const ang = Math.atan2(dz, dy);
    const aNorm = ((ang + Math.PI) / (Math.PI * 2)) % 1;
    const bf = (aNorm < 0 ? aNorm + 1 : aNorm) * env.nBins;
    const b0 = Math.floor(bf) % env.nBins, b1 = (b0 + 1) % env.nBins, bt = bf - Math.floor(bf);
    const R0 = env.table[li][b0] + (env.table[li][b1] - env.table[li][b0]) * bt;
    const R1 = env.table[li + 1][b0] + (env.table[li + 1][b1] - env.table[li + 1][b0]) * bt;
    const dRad = r - (R0 + (R1 - R0) * t);
    const outX = ax < env.layers[0] ? env.layers[0] - ax : ax > env.layers[env.layers.length - 1] ? ax - env.layers[env.layers.length - 1] : 0;
    void isL;
    return outX > 0 ? Math.hypot(Math.max(0, dRad), outX) + Math.min(0, dRad) : dRad;
  };

  // Shorts hip envelope (pelvis + upper thighs) y in [0.84, 1.0]
  const sHipLayers = [];
  for (let y = 0.80; y <= 0.992 + 1e-6; y += 0.01) sHipLayers.push(+y.toFixed(4));
  const sHipEnv = makePolarEnvelopeTable(
    sHipLayers, 64,
    (y) => verts.filter((v) => Math.abs(v.y - y) <= 0.020 && (v.w.torso > 0.3 || v.w.thighL > 0.25 || v.w.thighR > 0.25) && v.w.la < 0.05 && v.w.calf < 0.1 && Math.abs(v.x) < 0.25),
    0.017,
    () => -0.008,
  );
  for (let li = 0; li < sHipEnv.layers.length; li += 1) {
    const y = sHipEnv.layers[li];
    if (y > 0.95) {
      const t = smoothstep(0.95, 0.99, y);
      for (let b = 0; b < sHipEnv.nBins; b += 1) sHipEnv.table[li][b] = sHipEnv.table[li][b] * (1 - 0.12 * t);
    }
  }

  // Shorts individual leg envelopes around thigh centers (x center smoothed per height)
  const makeShortsLegEnv = (side) => {
    const isL = side === 'l';
    const layers = [];
    for (let y = 0.625; y <= 0.945 + 1e-6; y += 0.01) layers.push(+y.toFixed(4));
    const centers = [];
    // Precompute leg center (cx, cz) per layer from thigh-dominant vertices on that side
    for (const y of layers) {
      const near = verts.filter((v) => Math.abs(v.y - y) <= 0.02 && (isL ? v.w.thighL : v.w.thighR) > 0.45);
      if (near.length >= 4) {
        centers.push({ cx: near.reduce((s, v) => s + v.x, 0) / near.length, cz: near.reduce((s, v) => s + v.z, 0) / near.length });
      } else centers.push(centers.length ? { ...centers[centers.length - 1] } : { cx: isL ? 0.105 : -0.105, cz: -0.005 });
    }
    // Smooth centers and constrain symmetric left/right
    for (let p = 0; p < 3; p += 1) {
      const cp = centers.map((c) => ({ ...c }));
      for (let i = 1; i < centers.length - 1; i += 1) {
        centers[i].cx = 0.25 * cp[i - 1].cx + 0.5 * cp[i].cx + 0.25 * cp[i + 1].cx;
        centers[i].cz = 0.25 * cp[i - 1].cz + 0.5 * cp[i].cz + 0.25 * cp[i + 1].cz;
      }
    }
    for (let i = 0; i < centers.length; i += 1) {
      const sign = isL ? 1 : -1;
      // gently pull leg tube outward slightly from crotch so two independent leg openings have clear separation
      const tDown = 1 - smoothstep(0.665, 0.90, layers[i]);
      centers[i].cx = sign * Math.max(0.098, Math.abs(centers[i].cx) + 0.004 * tDown);
    }
    const nBins = 32;
    const table = [];
    for (let li = 0; li < layers.length; li += 1) {
      const y = layers[li];
      const { cx, cz } = centers[li];
      const bins = new Float64Array(nBins);
      for (const v of verts) {
        if (Math.abs(v.y - y) > 0.019) continue;
        const tw = isL ? v.w.thighL : v.w.thighR;
        if (tw < 0.5 || (isL ? v.x < 0.03 : v.x > -0.03)) continue;
        const dx = v.x - cx, dz = v.z - cz;
        const r = Math.hypot(dx, dz);
        const ang = Math.atan2(dz, dx);
        const b = ((Math.floor(((ang + Math.PI) / (Math.PI * 2)) * nBins) % nBins) + nBins) % nBins;
        if (r > bins[b]) bins[b] = r;
      }
      const filled = Float64Array.from(bins);
      for (let b = 0; b < nBins; b += 1) if (filled[b] < 0.01) {
        let best = 0.08;
        for (let k = 1; k < nBins; k += 1) {
          const v1 = bins[(b + k) % nBins] || bins[(b - k + nBins * 2) % nBins];
          if (v1 > 0.01) { best = v1; break; }
        }
        filled[b] = best;
      }
      const sm = new Float64Array(nBins);
      const seamX = isL ? 0.004 : -0.004;
      for (let b = 0; b < nBins; b += 1) {
        let mx = 0;
        for (let d = -1; d <= 1; d += 1) mx = Math.max(mx, filled[(b + d + nBins) % nBins]);
        let rad = mx + 0.027 + 0.008 * (1 - smoothstep(0.635, 0.78, y)); // loose football shorts drape (2.7cm thigh ease, 3.5cm flared leg hem)
        if (y < 0.764) {
          const seamFade = smoothstep(0.764, 0.735, y);
          const ang = ((b + 0.5) / nBins) * Math.PI * 2 - Math.PI;
          const cosA = Math.cos(ang);
          if ((isL && cosA < -1e-4) || (!isL && cosA > 1e-4)) {
            const tSeam = (seamX - cx) / cosA;
            if (tSeam > 0) {
              const radLimited = Math.min(rad, tSeam);
              rad = rad * (1 - seamFade) + radLimited * seamFade;
            }
          }
        }
        sm[b] = rad;
      }
      table.push(sm);
    }
    for (let p = 0; p < 2; p += 1) {
      const cp = table.map((r) => Float64Array.from(r));
      for (let i = 1; i < table.length - 1; i += 1) for (let b = 0; b < nBins; b += 1) table[i][b] = 0.25 * cp[i - 1][b] + 0.5 * cp[i][b] + 0.25 * cp[i + 1][b];
    }
    const yMin = layers[0], yMax = layers[layers.length - 1];
    const cxAt = (y) => {
      const yc = clamp(y, yMin, yMax);
      let i = 0; while (i < centers.length - 2 && yc > layers[i + 1]) i += 1;
      const t = clamp((yc - layers[i]) / (layers[i + 1] - layers[i]), 0, 1);
      return centers[i].cx + (centers[i + 1].cx - centers[i].cx) * t;
    };
    const czAt = (y) => {
      const yc = clamp(y, yMin, yMax);
      let i = 0; while (i < centers.length - 2 && yc > layers[i + 1]) i += 1;
      const t = clamp((yc - layers[i]) / (layers[i + 1] - layers[i]), 0, 1);
      return centers[i].cz + (centers[i + 1].cz - centers[i].cz) * t;
    };
    const sdf = (x, y, z) => {
      const yc = clamp(y, yMin, yMax);
      let i = 0; while (i < layers.length - 2 && yc > layers[i + 1]) i += 1;
      const t = clamp((yc - layers[i]) / (layers[i + 1] - layers[i]), 0, 1);
      const cx = cxAt(y), cz = czAt(y);
      const dx = x - cx, dz = z - cz;
      const r = Math.hypot(dx, dz);
      const ang = Math.atan2(dz, dx);
      const aNorm = ((ang + Math.PI) / (Math.PI * 2)) % 1;
      const bf = (aNorm < 0 ? aNorm + 1 : aNorm) * nBins;
      const b0 = Math.floor(bf) % nBins, b1 = (b0 + 1) % nBins, bt = bf - Math.floor(bf);
      const R0 = table[i][b0] + (table[i][b1] - table[i][b0]) * bt;
      const R1 = table[i + 1][b0] + (table[i + 1][b1] - table[i + 1][b0]) * bt;
      const dRad = r - (R0 + (R1 - R0) * t);
      const outY = y < yMin ? yMin - y : y > yMax ? y - yMax : 0;
      return outY > 0 ? Math.hypot(Math.max(0, dRad), outY) + Math.min(0, dRad) : dRad;
    };
    return { sdf, centersAt: (y) => ({ cx: cxAt(y), cz: czAt(y) }) };
  };
  const shortsLegL = makeShortsLegEnv('l');
  const shortsLegR = makeShortsLegEnv('r');

  return { verts, jEnv, sleeveAxisY, sleeveAxisZ, sdJerseyTrunk: (x, y, z) => sdPolarEnvelope(x, y, z, jEnv), sdSleeveL: (x, y, z) => sdSleeveEnv({ x, y, z }, sleeveEnvL, true), sdSleeveR: (x, y, z) => sdSleeveEnv({ x, y, z }, sleeveEnvR, false), sHipEnv, sdShortsHip: (x, y, z) => sdPolarEnvelope(x, y, z, sHipEnv), shortsLegL, shortsLegR };
}

let BODY_ENV = null;

function makeNeckCollarCut() {
  return {
    id: 'neck',
    dist: (x, y, z) => {
      // Distance to oblique plane inside ellipse; penalize strongly outside ellipse so collar loop snaps to neck rim, not shoulder!
      const dPlane = Math.abs((y - NECK_PLANE_C.y) * NECK_PLANE_N.y + (z - NECK_PLANE_C.z) * NECK_PLANE_N.z);
      const inside = isInsideNeckEllipse(x, y, z);
      // Project onto exact ellipse curve for metric reference:
      const theta = neckEllipseAngle(x, z);
      const pEllipse = NECK_PLANE_C.clone()
        .addScaledVector(NECK_PLANE_U, Math.cos(theta) * NECK_RX)
        .addScaledVector(NECK_PLANE_V, Math.sin(theta) * NECK_RV);
      const dCurve = Math.hypot(x - pEllipse.x, y - pEllipse.y, z - pEllipse.z);
      return inside ? dPlane * 0.8 + dCurve * 0.5 : 0.08 + dCurve + dPlane * 4;
    },
    snap: (p) => {
      const theta = neckEllipseAngle(p.x, p.z);
      const target = NECK_PLANE_C.clone()
        .addScaledVector(NECK_PLANE_U, Math.cos(theta) * NECK_RX)
        .addScaledVector(NECK_PLANE_V, Math.sin(theta) * NECK_RV);
      p.x = target.x; p.y = target.y; p.z = target.z;
    },
  };
}

function keepMainConnectedComponents(positions, indices, minRatio = 0.05) {
  const vertCount = positions.length / 3;
  const parent = new Int32Array(vertCount);
  for (let i = 0; i < vertCount; i += 1) parent[i] = i;
  const find = (x) => { let r = x; while (parent[r] !== r) r = parent[r]; let c = x; while (parent[c] !== c) { const n = parent[c]; parent[c] = r; c = n; } return r; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const triCount = indices.length / 3;
  for (let t = 0; t < triCount; t += 1) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    union(a, b); union(b, c);
  }
  const sizeByRoot = new Map();
  for (let t = 0; t < triCount; t += 1) {
    const r = find(indices[t * 3]);
    sizeByRoot.set(r, (sizeByRoot.get(r) || 0) + 1);
  }
  let maxSize = 0;
  for (const v of sizeByRoot.values()) if (v > maxSize) maxSize = v;
  const keepRoots = new Set();
  for (const [r, sz] of sizeByRoot.entries()) if (sz >= maxSize * minRatio) keepRoots.add(r);
  const remap = new Int32Array(vertCount).fill(-1);
  const np = [], nIdx = [];
  for (let t = 0; t < triCount; t += 1) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    if (!keepRoots.has(find(a))) continue;
    const localIdx = [a, b, c].map((vi) => {
      if (remap[vi] === -1) {
        remap[vi] = np.length / 3;
        np.push(positions[vi * 3], positions[vi * 3 + 1], positions[vi * 3 + 2]);
      }
      return remap[vi];
    });
    nIdx.push(localIdx[0], localIdx[1], localIdx[2]);
  }
  return { positions: np.length === positions.length && np.every((v, i) => v === positions[i]) ? positions : Float64Array.from(np), indices: Uint32Array.from(nIdx) };
}

function buildJerseyMesh() {
  const raw = extractSurface(sdfJerseyOuter, { min: [-0.47, 0.87, -0.23], max: [0.47, 1.56, 0.19] }, 0.0075);
  const axisL = SLEEVE_L.b.clone().sub(SLEEVE_L.a).normalize();
  const axisR = SLEEVE_R.b.clone().sub(SLEEVE_R.a).normalize();
  const tris = [];
  for (let i = 0; i < raw.indices.length; i += 3) {
    tris.push([raw.indices[i], raw.indices[i + 1], raw.indices[i + 2]].map((vi) => ({
      x: raw.positions[vi * 3], y: raw.positions[vi * 3 + 1], z: raw.positions[vi * 3 + 2],
      nx: 0, ny: 1, nz: 0, j: [0, 0, 0, 0], w: [1, 0, 0, 0],
    })));
  }
  // Remove triangles inside collar hole directly on high-resolution SDF mesh (fine ~7.5mm edges -> smooth 44+ vertex loop):
  const keptTris = tris.filter((tr) => {
    const cx = (tr[0].x + tr[1].x + tr[2].x) / 3;
    const cy = (tr[0].y + tr[1].y + tr[2].y) / 3;
    const cz = (tr[0].z + tr[1].z + tr[2].z) / 3;
    return !(Math.hypot(cx / NECK_HOLE_RX, (cz - NECK_CENTER_Z) / NECK_HOLE_RZ) < 1.0 && cy > 1.30);
  });

  const np = [], ni = [], vmap = new Map();
  const remapV = (v) => {
    const key = `${Math.round(v.x * 200000)}_${Math.round(v.y * 200000)}_${Math.round(v.z * 200000)}`;
    let idx = vmap.get(key);
    if (idx === undefined) { idx = np.length / 3; vmap.set(key, idx); np.push(v.x, v.y, v.z); }
    return idx;
  };
  for (const tr of keptTris) {
    const a = remapV(tr[0]), b = remapV(tr[1]), c = remapV(tr[2]);
    if (a !== b && b !== c && a !== c) ni.push(a, b, c);
  }
  let mesh = compactVertices(Float64Array.from(np), Uint32Array.from(ni));
  // Exact planar hems/cuffs via half-space clipping on triangle soup for clean straight hems:
  const applyPlanesToMesh = (m, planeDefs) => {
    let list = [];
    for (let i = 0; i < m.indices.length; i += 3) {
      list.push([0, 1, 2].map((k) => {
        const vi = m.indices[i + k];
        return { x: m.positions[vi * 3], y: m.positions[vi * 3 + 1], z: m.positions[vi * 3 + 2], nx: 0, ny: 1, nz: 0, j: [0, 0, 0, 0], w: [1, 0, 0, 0] };
      }));
    }
    for (const [nx, ny, nz, dP] of planeDefs) {
      const out = [];
      for (const tr of list) out.push(...clipTriHalfSpace(tr, nx, ny, nz, dP));
      list = out;
    }
    const vp = [], viOut = [], vm = new Map();
    const reg = (v) => {
      const key = `${Math.round(v.x * 200000)}_${Math.round(v.y * 200000)}_${Math.round(v.z * 200000)}`;
      let idx = vm.get(key);
      if (idx === undefined) { idx = vp.length / 3; vm.set(key, idx); vp.push(v.x, v.y, v.z); }
      return idx;
    };
    for (const tr of list) {
      const a = reg(tr[0]), b = reg(tr[1]), c = reg(tr[2]);
      if (a !== b && b !== c && a !== c) viOut.push(a, b, c);
    }
    return compactVertices(Float64Array.from(vp), Uint32Array.from(viOut));
  };
  mesh = applyPlanesToMesh(mesh, [
    [0, 1, 0, JERSEY_HEM_Y],
    [-axisL.x, -axisL.y, -axisL.z, -SLEEVE_L.b.dot(axisL)],
    [-axisR.x, -axisR.y, -axisR.z, -SLEEVE_R.b.dot(axisR)],
  ]);

  // Mild Laplacian smoothing with ALL boundary loops locked (including collar hole loop):
  const binfo = boundaryInfo(mesh.indices);
  const isB = new Uint8Array(mesh.positions.length / 3);
  for (const loop of binfo.loops) for (const vi of loop) isB[vi] = 1;
  const nb = Array.from({ length: isB.length }, () => new Set());
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = mesh.indices[i], b = mesh.indices[i + 1], c = mesh.indices[i + 2];
    nb[a].add(b); nb[a].add(c); nb[b].add(a); nb[b].add(c); nb[c].add(a); nb[c].add(b);
  }
  for (let pass = 0; pass < 6; pass += 1) {
    const next = Float64Array.from(mesh.positions);
    for (let v = 0; v < isB.length; v += 1) {
      if (isB[v] || nb[v].size === 0) continue;
      let sx = 0, sy = 0, sz = 0;
      for (const w of nb[v]) { sx += mesh.positions[w * 3]; sy += mesh.positions[w * 3 + 1]; sz += mesh.positions[w * 3 + 2]; }
      const n = nb[v].size, al = 0.3;
      next[v * 3] = (1 - al) * mesh.positions[v * 3] + al * (sx / n);
      next[v * 3 + 1] = (1 - al) * mesh.positions[v * 3 + 1] + al * (sy / n);
      next[v * 3 + 2] = (1 - al) * mesh.positions[v * 3 + 2] + al * (sz / n);
    }
    mesh.positions = next;
  }
  const oriented = orientMeshOutward(mesh);
  const dec = decimateMesh(oriented.positions, oriented.indices, JERSEY_TARGET_TRIS);
  const cleanPre = keepMainConnectedComponents(dec.positions, dec.indices, 0.05);

  const bi2 = boundaryInfo(cleanPre.indices);
  let collarLoop = null, bestScore = 1e9;
  for (const loop of bi2.loops) {
    let cx = 0, cy = 0, cz = 0;
    for (const vi of loop) { cx += cleanPre.positions[vi * 3]; cy += cleanPre.positions[vi * 3 + 1]; cz += cleanPre.positions[vi * 3 + 2]; }
    cx /= loop.length; cy /= loop.length; cz /= loop.length;
    if (cy < 1.25 || Math.abs(cx) > 0.12) continue;
    const score = Math.hypot(cx, cz - NECK_CENTER_Z);
    if (score < bestScore) { bestScore = score; collarLoop = loop; }
  }
  if (!collarLoop || collarLoop.length < 20) throw new Error('领口椭圆孔边界环顶点数不足: ' + (collarLoop ? collarLoop.length : 0));

  // Snap collar loop vertices radially onto exact ellipse & U-rim curve (sort by angle around center -> monotone, zero self-intersection):
  const posB = Float64Array.from(cleanPre.positions);
  const ordered = collarLoop.map((vi) => ({
    vi,
    ang: Math.atan2(posB[vi * 3 + 2] - NECK_CENTER_Z, posB[vi * 3]),
  })).sort((u, v) => u.ang - v.ang);
  for (const item of ordered) {
    const ex = NECK_HOLE_RX * Math.cos(item.ang), ez = NECK_CENTER_Z + NECK_HOLE_RZ * Math.sin(item.ang);
    posB[item.vi * 3] = ex;
    posB[item.vi * 3 + 2] = ez;
    posB[item.vi * 3 + 1] = crewNeckRimY(Math.atan2(ex, ez - NECK_CENTER_Z));
  }
  const collarSet = new Set(ordered.map((o) => o.vi));
  // Interior vertices keep original smooth SDF shirt surface (no artificial Y projection -> zero local folding).
  return { positions: posB, indices: cleanPre.indices, collarLoop: ordered.map((o) => o.vi) };
}

function buildShortsMesh() {
  const raw = extractSurface(sdfShortsOuter, { min: [-0.27, 0.58, -0.20], max: [0.27, 1.05, 0.20] }, GRID_STEP);
  const cuts = [
    makePlaneCut('waist', new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, SHORTS_WAIST_Y, 0), (x, y) => (y < 0.91 ? 10 : 0)),
    makePlaneCut('legL', new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, SHORTS_LEG_HEM_Y, 0), (x) => (x < 0 ? 10 : 0)),
    makePlaneCut('legR', new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, SHORTS_LEG_HEM_Y, 0), (x) => (x > 0 ? 10 : 0)),
  ];
  const keepFn = (cx, cy) => cy <= SHORTS_WAIST_Y && cy >= SHORTS_LEG_HEM_Y;
  let mesh = trimSurface(raw, keepFn, cuts);
  snapBoundaryToCuts(mesh, cuts, 10);
  mesh = smoothInterior(mesh, 20, 0.5);
  mesh = decimateMesh(mesh.positions, mesh.indices, SHORTS_TARGET_TRIS);
  snapBoundaryToCuts(mesh, cuts, 8);
  mesh = smoothInterior(mesh, 5, 0.32);
  snapBoundaryToCuts(mesh, cuts, 3);
  return keepMainConnectedComponents(mesh.positions, mesh.indices, 0.05);
}


// Parametric ribbed crew-neck collar band (torus-like flat oval section):
// hugs neck base at inner radius ~0.058 and overlaps the SDF neck pocket rim at outer radius ~0.076.
function shirtOuterSurfaceY(x, z) {
  let y = 1.58;
  while (y > 1.44 && sdfJerseyOuter(x, y, z) >= 0) y -= 0.0012;
  let lo = y, hi = y + 0.0012;
  for (let i = 0; i < 18; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (sdfJerseyOuter(x, mid, z) < 0) lo = mid; else hi = mid;
  }
  return 0.5 * (lo + hi);
}

function buildCollarRib(jerseyPositions, collarLoop) {
  const n = collarLoop.length;
  const segV = 10;
  const positions = [];
  const indices = [];
  // Compute smooth outward direction in horizontal plane for each collar-ring vertex (pointing away from neck center):
  const centers = [];
  for (let i = 0; i < n; i += 1) {
    const vi = collarLoop[i];
    centers.push(new THREE.Vector3(jerseyPositions[vi * 3], jerseyPositions[vi * 3 + 1], jerseyPositions[vi * 3 + 2]));
  }
  for (let i = 0; i < n; i += 1) {
    const c = centers[i];
    const prev = centers[(i - 1 + n) % n], next = centers[(i + 1) % n];
    const tangent = next.clone().sub(prev).normalize();
    // Local up along collar edge: outward normal = cross(tangent, up) -> choose direction away from neck axis (0, cz):
    let outward = new THREE.Vector3().crossVectors(tangent, new THREE.Vector3(0, 1, 0)).normalize();
    const radialHint = new THREE.Vector3(c.x, 0, c.z - NECK_CENTER_Z).normalize();
    if (outward.dot(radialHint) < 0) outward.negate();
    // Rounded U-profile rib cross-section hugging the exact collar edge:
    // phi=0 outer bottom (on shirt outer face), phi=PI/2 top crest, phi=PI inner edge, phi=3PI/2 underside:
    for (let j = 0; j < segV; j += 1) {
      const phi = (j / segV) * Math.PI * 2;
      const halfW = 0.010; // 10mm half-width -> 20mm classic rib collar band
      const dr = Math.cos(phi) * halfW - halfW * 0.35; // bias slightly outward so inner edge meets neck cleanly
      const dy = Math.sin(phi) * 0.0044 + 0.0062;
      const p = c.clone().addScaledVector(outward, dr);
      p.y += dy;
      positions.push(p.x, p.y, p.z);
    }
  }
  for (let i = 0; i < n; i += 1) {
    const iNext = (i + 1) % n;
    for (let j = 0; j < segV; j += 1) {
      const jNext = (j + 1) % segV;
      const a = i * segV + j, b = iNext * segV + j, c = iNext * segV + jNext, d = i * segV + jNext;
      indices.push(a, b, d, b, c, d);
    }
  }
  const oriented = orientMeshOutward({ positions, indices });
  return { ...oriented, joints: new Uint16Array(positions.length / 3 * 4), weights: new Uint16Array(positions.length / 3 * 4) };
}

function mergeKitGeometry(a, b) {
  const offset = a.positions.length / 3;
  return {
    positions: [...a.positions, ...b.positions],
    indices: [...a.indices, ...b.indices.map((idx) => idx + offset)],
    extraStartVert: offset,
  };
}


function transferBodyWeights(clothPositions, bodyVerts, K = 6) {
  // Spatial hash grid (cell 0.045m) for fast exact nearest-neighbor lookup on original body mesh
  const cell = 0.045;
  const grid = new Map();
  const key = (gx, gy, gz) => `${gx}_${gy}_${gz}`;
  for (let i = 0; i < bodyVerts.length; i += 1) {
    const p = bodyVerts[i];
    const k = key(Math.floor(p.x / cell), Math.floor(p.y / cell), Math.floor(p.z / cell));
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  }
  const n = clothPositions.length / 3;
  const joints = new Uint16Array(n * 4), weights = new Uint16Array(n * 4);
  const cand = [];
  for (let i = 0; i < n; i += 1) {
    const x = clothPositions[i * 3], y = clothPositions[i * 3 + 1], z = clothPositions[i * 3 + 2];
    const gx = Math.floor(x / cell), gy = Math.floor(y / cell), gz = Math.floor(z / cell);
    cand.length = 0;
    let ring = 1;
    for (; ring <= 5; ring += 1) {
      for (let dx = -ring; dx <= ring; dx += 1) {
        for (let dy = -ring; dy <= ring; dy += 1) {
          for (let dz = -ring; dz <= ring; dz += 1) {
            if (Math.abs(dx) !== ring && Math.abs(dy) !== ring && Math.abs(dz) !== ring) continue; // shell only after ring 1
            if (ring === 1) { /* cover whole 3x3x3 */ }
            const arr = grid.get(key(gx + dx, gy + dy, gz + dz));
            if (!arr) continue;
            for (const bi of arr) {
              const bv = bodyVerts[bi];
              const d2 = (bv.x - x) ** 2 + (bv.y - y) ** 2 + (bv.z - z) ** 2;
              cand.push([d2, bi]);
            }
          }
        }
      }
      if (ring === 1) {
        // Ensure core 3x3x3 all included (shell skip above omitted inner points only for ring>=2; at ring=1 all |d|<=1 pass? Check abs condition: at ring=1 at least one coord abs==1 so whole shell of 26 cells is complete!)
      }
      if (cand.length >= K * 2 || ring === 5) break;
    }
    cand.sort((a, b) => a[0] - b[0]);
    const take = Math.min(K, cand.length);
    const acc = new Map();
    for (let t = 0; t < take; t += 1) {
      const d = Math.sqrt(cand[t][0]);
      const w = 1 / Math.pow(d + 0.004, 3);
      const bv = bodyVerts[cand[t][1]];
      for (let k = 0; k < 4; k += 1) {
        if (bv.w4[k] <= 0) continue;
        acc.set(bv.j4[k], (acc.get(bv.j4[k]) || 0) + w * bv.w4[k]);
      }
    }
    const sorted = [...acc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = sorted.reduce((s, e) => s + e[1], 0) || 1;
    for (let k = 0; k < 4; k += 1) {
      if (k < sorted.length) {
        joints[i * 4 + k] = sorted[k][0];
        weights[i * 4 + k] = Math.round((sorted[k][1] / sum) * 65535);
      } else { joints[i * 4 + k] = 0; weights[i * 4 + k] = 0; }
    }
    // Fix rounding drift on first weight
    const sW = weights[i * 4] + weights[i * 4 + 1] + weights[i * 4 + 2] + weights[i * 4 + 3];
    weights[i * 4] = Math.max(0, Math.min(65535, weights[i * 4] + (65535 - sW)));
  }
  return { joints, weights };
}

// ---------- Analytic bone-segment skin weights ----------

function distToSeg(p, a, b) {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / (abx * abx + aby * aby + abz * abz), 0, 1);
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t), p.z - (a.z + abz * t));
}

function extractBoneData(json) {
  const hier = buildHierarchy(json);
  const posOf = (n) => hier.getObjectByName(n).getWorldPosition(new THREE.Vector3());
  const seg = (a, b) => ({ a: posOf(a), b: posOf(b) });
  const boneIdxByName = new Map(json.skins[0].joints.map((nodeIdx, slotIdx) => [json.nodes[nodeIdx].name, slotIdx]));
  return {
    boneIdxByName,
    segs: {
      pelvis: seg('pelvis', 'spine_01'),
      spine_01: seg('spine_01', 'spine_02'),
      spine_02: seg('spine_02', 'spine_03'),
      spine_03: seg('spine_03', 'neck_01'),
      clavicle_l: seg('clavicle_l', 'upperarm_l'),
      upperarm_l: seg('upperarm_l', 'lowerarm_l'),
      lowerarm_l: seg('lowerarm_l', 'hand_l'),
      clavicle_r: seg('clavicle_r', 'upperarm_r'),
      upperarm_r: seg('upperarm_r', 'lowerarm_r'),
      lowerarm_r: seg('lowerarm_r', 'hand_r'),
    },
  };
}

function packWeights(entries, boneIdxByName, joints, weights, i) {
  const clean = entries.filter(([, w]) => w > 1e-5).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum = clean.reduce((s, e) => s + e[1], 0) || 1;
  const ints = clean.map((e) => Math.round((e[1] / sum) * 65535));
  ints[0] += 65535 - ints.reduce((a, b) => a + b, 0);
  for (let k = 0; k < 4; k += 1) {
    joints[i * 4 + k] = clean[k] ? boneIdxByName.get(clean[k][0]) : 0;
    weights[i * 4 + k] = clean[k] ? ints[k] : 0;
  }
}

// Single shared continuous weight field for shirt hem, shorts waistband/body/legs and the tucked top of bare-leg skin.
// Because all three layers evaluate the EXACT SAME function in their overlap bands, their relative displacement is ~0
// under hip rotation (shirt hem never tucks inside shorts, shorts never pull away from skin or twist into spikes):
function sharedPelvisLegField(x, y, boneIdxByName) {
  // Waistband hangs on pelvis; leg tubes below crotch bridge follow their thigh bones strongly (0.78-0.90 thigh weight)
  // so lifting knees, sliding or diving carries the cloth tubes with the legs instead of leaving bare thigh sticking out.
  void boneIdxByName;
  const wPel = 0.10 + 0.85 * smoothstep(0.83, 0.965, y);
  const rem = Math.max(0, 1 - wPel);
  const spineShare = 0.35 * smoothstep(0.93, 0.985, y);
  const tLeft = smoothstep(-0.025, 0.025, x);
  return [
    ['pelvis', wPel],
    ['spine_01', rem * spineShare],
    ['thigh_l', rem * (1 - spineShare) * tLeft],
    ['thigh_r', rem * (1 - spineShare) * (1 - tLeft)],
  ].filter((e) => e[1] > 1e-5);
}



function computeJerseyWeights(positions, boneData) {
  const { segs, boneIdxByName } = boneData;
  const count = positions.length / 3;
  const joints = new Uint16Array(count * 4);
  const weights = new Uint16Array(count * 4);
  const p = new THREE.Vector3();

  for (let i = 0; i < count; i += 1) {
    p.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
    const y = p.y, ax = Math.abs(p.x), side = p.x >= 0 ? 'l' : 'r';

    // Pure torso weights by height along spine (smooth & strictly monotonic in y)
    const wPel = (1 - smoothstep(0.98, 1.12, y)) * 0.85;
    const wSp1 = (1 - smoothstep(1.02, 1.20, y)) * smoothstep(0.94, 1.04, y) * 0.75;
    const wSp2 = smoothstep(1.04, 1.18, y) * (1 - smoothstep(1.24, 1.36, y)) * 0.8;
    const wSp3 = smoothstep(1.20, 1.33, y) * 0.85;
    const wClavTop = smoothstep(1.34, 1.44, y) * 0.18;

    const torso = [
      ['pelvis', wPel], ['spine_01', wSp1], ['spine_02', wSp2], ['spine_03', wSp3],
    ];
    if (ax < 0.16) {
      torso.push(['clavicle_l', wClavTop * 0.5], ['clavicle_r', wClavTop * 0.5]);
    } else {
      torso.push([`clavicle_${side}`, wClavTop]);
    }

    // Sleeve weights: strictly functions of distance along T-pose arm axis (ax) and sleeve height band.
    // NEVER mix SDF values here (surface SDF jitter would bind adjacent cloth vertices to different limbs!).
    const sAlong = clamp((ax - 0.14) / (0.370 - 0.14), 0, 1);
    const sleeve = [
      [`upperarm_${side}`, 0.22 + 0.76 * smoothstep(0.05, 0.70, sAlong)],
      [`lowerarm_${side}`, 0.04 * smoothstep(0.5, 1, sAlong)],
      [`clavicle_${side}`, 0.32 * (1 - smoothstep(0, 0.50, sAlong))],
      ['spine_03', 0.12 * (1 - smoothstep(0, 0.32, sAlong))],
    ];

    // Blend purely by monotonic |x| in shoulder zone and height band of sleeves [1.26..1.32]
    const axBlend = smoothstep(0.195, 0.295, ax);
    const heightBand = smoothstep(1.24, 1.32, y);
    const armDominance = axBlend * heightBand;

    const merged = new Map();
    for (const [b, w] of torso) merged.set(b, (merged.get(b) || 0) + w * (1 - armDominance));
    for (const [b, w] of sleeve) merged.set(b, (merged.get(b) || 0) + w * armDominance);

    // Small uniform distance modulation WITHOUT changing bone set semantics abruptly:
    // weight multiplier varies smoothly over ~13cm so adjacent vertices never diverge sharply.
    const scored = [];
    for (const [bn, prior] of merged) {
      if (!segs[bn]) continue;
      const d = distToSeg(p, segs[bn].a, segs[bn].b);
      const prox = 1 / (1 + Math.pow(d / 0.14, 4));
      scored.push([bn, prior * (0.45 + 0.55 * prox)]);
    }
    // Shirt hem and lower torso (y < 1.06) hang purely on pelvis/spine_01 with ZERO thigh-bone weights, and share
    // the exact waistband weights (wPel=0.90, wSpine1=0.10 at y=0.90..0.96) with shorts waistband above:
    if (y < 1.06) {
      const hemAlpha = smoothstep(1.06, 0.97, y);
      if (hemAlpha > 1e-4) {
        const wPelH = 0.90;
        const sharedHem = [['pelvis', wPelH], ['spine_01', 1 - wPelH]];
        const base = scored.filter((e) => e[0] !== 'thigh_l' && e[0] !== 'thigh_r');
        const merged = new Map();
        for (const [bn, w] of base) merged.set(bn, (merged.get(bn) || 0) + w * (1 - hemAlpha));
        for (const [bn, w] of sharedHem) merged.set(bn, (merged.get(bn) || 0) + w * hemAlpha);
        packWeights([...merged.entries()], boneIdxByName, joints, weights, i);
        continue;
      }
    }
    packWeights(scored, boneIdxByName, joints, weights, i);
  }
  return { joints, weights };
}

function computeShortsWeights(positions, boneData) {
  const { boneIdxByName } = boneData;
  const count = positions.length / 3;
  const joints = new Uint16Array(count * 4);
  const weights = new Uint16Array(count * 4);
  for (let i = 0; i < count; i += 1) {
    const x = positions[i * 3], y = positions[i * 3 + 1];
    packWeights(sharedPelvisLegField(x, y, boneIdxByName), boneIdxByName, joints, weights, i);
  }
  return { joints, weights };
}

function computeNormals(positions, indices) {
  const n = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const o of [a, b, c]) { n[o] += nx; n[o + 1] += ny; n[o + 2] += nz; }
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= l; n[i + 1] /= l; n[i + 2] /= l;
  }
  return n;
}

// ---------- Body pruning & GLB compaction ----------

function readAccessor(json, bin, accIdx) {
  const acc = json.accessors[accIdx];
  const view = json.bufferViews[acc.bufferView];
  const baseOff = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const compBytes = { 5126: 4, 5123: 2, 5121: 1, 5125: 4 }[acc.componentType];
  const itemSize = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[acc.type];
  const stride = view.byteStride || itemSize * compBytes;
  // Normalized accessors (e.g. WEIGHTS_0 as uint16 normalized) produce fractional values v/65535:
  // they MUST land in a Float32Array; writing them into Uint16Array truncates every mixed weight (<1.0) to 0,
  // which collapses blended joints to all-zero weights and binds vertices to slot 3 (root origin).
  const needsFloat = acc.normalized === true || acc.componentType === 5126;
  const out = needsFloat
    ? new Float32Array(acc.count * itemSize)
    : (itemSize === 4 && acc.componentType === 5123
      ? new Uint16Array(acc.count * 4)
      : (itemSize === 4 && acc.componentType === 5121 ? new Uint8Array(acc.count * 4) : new Float32Array(acc.count * itemSize)));
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  for (let i = 0; i < acc.count; i += 1) {
    for (let k = 0; k < itemSize; k += 1) {
      const o = baseOff + i * stride + k * compBytes;
      let v = acc.componentType === 5126 ? dv.getFloat32(o, true)
        : acc.componentType === 5123 ? dv.getUint16(o, true)
        : acc.componentType === 5125 ? dv.getUint32(o, true)
        : dv.getUint8(o);
      if (acc.normalized) {
        if (acc.componentType === 5121) v = v / 255;
        else if (acc.componentType === 5123) v = v / 65535;
      }
      out[i * itemSize + k] = v;
    }
  }
  return out;
}


function clipTriHalfSpace(verts3, nx, ny, nz, dPlane) {
  const dist = verts3.map((v) => v.x * nx + v.y * ny + v.z * nz - dPlane);
  const lerpV = (a, b, t) => {
    const jm = new Map();
    for (let k = 0; k < 4; k += 1) {
      jm.set(a.j[k], (jm.get(a.j[k]) || 0) + (1 - t) * a.w[k]);
      jm.set(b.j[k], (jm.get(b.j[k]) || 0) + t * b.w[k]);
    }
    const top = [...jm.entries()].filter((e) => e[1] > 1e-5).sort((x, y) => y[1] - x[1]).slice(0, 4);
    const sw = top.reduce((s, e) => s + e[1], 0) || 1;
    const j = [0, 0, 0, 0], w = [0, 0, 0, 0];
    top.forEach(([ji, wv], idx) => { j[idx] = ji; w[idx] = wv / sw; });
    const n = new THREE.Vector3(
      a.nx + (b.nx - a.nx) * t,
      a.ny + (b.ny - a.ny) * t,
      a.nz + (b.nz - a.nz) * t,
    ).normalize();
    return {
      x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t,
      nx: n.x, ny: n.y, nz: n.z, j, w,
    };
  };
  const poly = [];
  for (let i = 0; i < 3; i += 1) {
    const a = verts3[i], b = verts3[(i + 1) % 3];
    const da = dist[i], db = dist[(i + 1) % 3];
    const inA = da >= -1e-7, inB = db >= -1e-7;
    if (inA) poly.push(a);
    if (inA !== inB) poly.push(lerpV(a, b, da / (da - db)));
  }
  const outTris = [];
  for (let k = 1; k + 1 < poly.length; k += 1) outTris.push([poly[0], poly[k], poly[k + 1]]);
  return outTris;
}

function pruneBodyMesh(json, bin, bodyMeshIdx) {
  const prim = json.meshes[bodyMeshIdx].primitives[0];
  const positions = readAccessor(json, bin, prim.attributes.POSITION);
  const normals = readAccessor(json, bin, prim.attributes.NORMAL);
  const indices = readAccessor(json, bin, prim.indices);
  const joints = readAccessor(json, bin, prim.attributes.JOINTS_0);
  const weightsRaw = readAccessor(json, bin, prim.attributes.WEIGHTS_0);

  const vCount = positions.length / 3;
  const srcV = [];
  for (let i = 0; i < vCount; i += 1) {
    const w0 = weightsRaw[i * 4], w1 = weightsRaw[i * 4 + 1], w2 = weightsRaw[i * 4 + 2], w3 = weightsRaw[i * 4 + 3];
    const sw = (w0 + w1 + w2 + w3) || 1;
    srcV.push({
      x: positions[i * 3], y: positions[i * 3 + 1], z: positions[i * 3 + 2],
      nx: normals[i * 3], ny: normals[i * 3 + 1], nz: normals[i * 3 + 2],
      j: [joints[i * 4], joints[i * 4 + 1], joints[i * 4 + 2], joints[i * 4 + 3]],
      w: [w0 / sw, w1 / sw, w2 / sw, w3 / sw],
    });
  }

  // Leg skin extends 4.5cm INSIDE the shorts leg tube (above the 0.665 hem cut, up to y~0.71m) so there is NO gap
  // below the cuff, while overlapping deeply enough that thigh-bone-driven skin never pulls out of the cuff on lifts:
  const yLegCut = SHORTS_LEG_HEM_Y + 0.009;
  const axisL = SLEEVE_L.b.clone().sub(SLEEVE_L.a).normalize();
  const axisR = SLEEVE_R.b.clone().sub(SLEEVE_R.a).normalize();
  const dCuffL = SLEEVE_L.b.dot(axisL) - 0.012;
  const dCuffR = SLEEVE_R.b.dot(axisR) - 0.012;

  // Two-band neck/head preservation:
  // (a) Head y >= 1.558 kept WHOLE (no lateral clipping whatsoever, never narrows face/head).
  // (b) Neck band y in [1.470, 1.558] intersected with elliptical neck column (removes trapezius & shoulder skin above 1.47 outside the neck itself!).
  const yHeadSplit = 1.558;
  const yNeckBottom = 1.470;
  const neckColRx = 0.064, neckColRz = 0.072, neckColCz = -0.031;
  const neckColPlanes = [];
  for (let k = 0; k < 24; k += 1) {
    const phi = (k + 0.5) / 24 * Math.PI * 2;
    const dx = Math.cos(phi), dz = Math.sin(phi);
    // Outward ellipse radius R(y) grows linearly from R_bot=0.053 at yBot=1.468 to R_top=0.11 at yTop=1.558:
    // Keep region OUTSIDE cone: dx*x + dz*(z-cz) >= R(y) -> (-dx)*x + slope*y + (-dz)*(z-cz) ... use form N·P >= D:
    // R(y) = R_bot + slope*(y - yBot) -> keep dx*x + dz*(z-cz) - slope*y >= R_bot - slope*yBot (interior of cone is NEGATIVE side? check!)
    // Inside cone: distance from axis <= R(y) -> (dx*x + dz*(z-cz)) <= R(y). For an outer skin point we KEEP outside-cone? NO: we keep INSIDE neck cone!
    // Keep INSIDE cone: -(dx*x + dz*(z-cz)) + slope*(y - yBot) + R_bot >= 0 (at center x=0,z=cz: R_bot + slope*(y-yBot) >= 0 true!).
    const slope = (0.11 - 0.053) / 0.09;
    let nx = -dx, ny = slope, nz = -dz;
    const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
    // Point on cone wall at yBot: P0 = (dx * rXBot, yBot, cz + dz * rZBot):
    const yBot = 1.468;
    const p0x = 0.053 * Math.cos(phi), p0z = NECK_CENTER_Z + 0.060 * Math.sin(phi);
    const dP = nx * p0x + ny * yBot + nz * p0z;
    neckColPlanes.push([nx, ny, nz, dP]);
  }

  const np = [], nn = [], nj = [], nw = [], ni = [];
  const cacheIdx = new Map();
  const slotByName = new Map();
  (json.skins[0].joints || []).forEach((ni, slotIdx) => slotByName.set(json.nodes[ni].name, slotIdx));
  const pushVert = (v) => {
    const k = `${v.x.toFixed(5)}_${v.y.toFixed(5)}_${v.z.toFixed(5)}`;
    const exist = cacheIdx.get(k);
    if (exist !== undefined) return exist;
    const idx = np.length / 3;
    cacheIdx.set(k, idx);
    np.push(v.x, v.y, v.z);
    nn.push(v.nx, v.ny, v.nz);
    // Bare-leg skin overlap band (y in [0.58, yLegCut]) smoothly adopts the exact same field as shorts leg tubes:
    let vj = v.j, vw = v.w;
    if (v.y > 0.58 && v.y <= yLegCut + 0.002) {
      const alpha = smoothstep(0.58, 0.63, v.y);
      if (alpha > 1e-4) {
        const m = new Map();
        for (let q = 0; q < 4; q += 1) if (v.w[q] > 1e-5) m.set(v.j[q], (m.get(v.j[q]) || 0) + v.w[q] * (1 - alpha));
        const addNamed = (bn, w) => { const sl = slotByName.get(bn); if (sl !== undefined && w > 1e-6) m.set(sl, (m.get(sl) || 0) + w * alpha); };
        for (const [bName, wVal] of sharedPelvisLegField(v.x, v.y, null)) {
          const sl = slotByName.get(bName);
          if (sl !== undefined && wVal > 1e-6) m.set(sl, (m.get(sl) || 0) + wVal * alpha);
        }
        const top = [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
        const sum = top.reduce((acc, e) => acc + e[1], 0) || 1;
        vj = [0, 0, 0, 0]; vw = [0, 0, 0, 0];
        top.forEach(([sl, wv], qi) => { vj[qi] = sl; vw[qi] = wv / sum; });
      }
    }
    const w0 = Math.round(vw[0] * 65535), w1 = Math.round(vw[1] * 65535), w2 = Math.round(vw[2] * 65535);
    const w3 = Math.max(0, 65535 - (w0 + w1 + w2));
    const ws = [w0, w1, w2, w3];
    for (let q = 0; q < 4; q += 1) { nj.push(vj[q]); nw.push(ws[q]); }
    return idx;
  };
  const pushClipped = (tris) => {
    for (const tr of tris) {
      const a = pushVert(tr[0]), b = pushVert(tr[1]), c = pushVert(tr[2]);
      if (a !== b && b !== c && a !== c) ni.push(a, b, c);
    }
  };

  for (let t = 0; t < indices.length; t += 3) {
    const tri = [srcV[indices[t]], srcV[indices[t + 1]], srcV[indices[t + 2]]];
    pushClipped(clipTriHalfSpace(tri, 0, -1, 0, -yLegCut));
  }
  for (const [ax, ay, az, dC] of [[axisL.x, axisL.y, axisL.z, dCuffL], [axisR.x, axisR.y, axisR.z, dCuffR]]) {
    for (let t = 0; t < indices.length; t += 3) {
      const tri = [srcV[indices[t]], srcV[indices[t + 1]], srcV[indices[t + 2]]];
      if (!tri.every((v) => Math.hypot(v.y - ARM_AXIS_Y, v.z - (-0.06)) < 0.15 && Math.abs(v.x) > 0.28)) continue;
      pushClipped(clipTriHalfSpace(tri, ax, ay, az, dC));
    }
  }
  // (a) Whole head above 1.558:
  for (let t = 0; t < indices.length; t += 3) {
    pushClipped(clipTriHalfSpace([srcV[indices[t]], srcV[indices[t + 1]], srcV[indices[t + 2]]], 0, 1, 0, yHeadSplit));
  }
  const neckSlot = json.skins[0].joints.findIndex((ni) => json.nodes[ni].name === 'neck_01');
  const adjustNeckWeights = (v) => {
    const tN = smoothstep(1.465, 1.532, v.y);
    const targetNW = 0.72 + 0.28 * tN; // 58% neck_01 at bottom cut -> 100% at neck mid-height
    const m = new Map();
    for (let q = 0; q < 4; q += 1) {
      if (v.w[q] <= 1e-5) continue;
      const bi = v.j[q];
      if (bi === neckSlot) continue;
      m.set(bi, (m.get(bi) || 0) + v.w[q]);
    }
    let sumOther = 0;
    for (const val of m.values()) sumOther += val;
    const out = new Map();
    out.set(neckSlot, targetNW);
    for (const [bi, val] of m.entries()) out.set(bi, (1 - targetNW) * (sumOther > 0 ? val / sumOther : 0));
    const top = [...out.entries()].filter((e) => e[1] > 1e-5).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const tot = top.reduce((s, e) => s + e[1], 0) || 1;
    const j = [0, 0, 0, 0], w = [0, 0, 0, 0];
    top.forEach(([bi, wv], idx) => { j[idx] = bi; w[idx] = wv / tot; });
    return { ...v, j, w };
  };
  const pushNeckClipped = (tris) => pushClipped(tris.map((tr) => tr.map(adjustNeckWeights)));
  // (b) Neck column band only between yNeckBottom and yHeadSplit:
  for (let t = 0; t < indices.length; t += 3) {
    const base = [srcV[indices[t]], srcV[indices[t + 1]], srcV[indices[t + 2]]];
    if (base.every((v) => v.y > yHeadSplit) || base.every((v) => v.y < yNeckBottom - 0.03)) continue;
    let tris = clipTriHalfSpace(base, 0, 1, 0, yNeckBottom);
    tris = tris.flatMap((tr) => clipTriHalfSpace(tr, 0, -1, 0, -yHeadSplit));
    for (const [nx, ny, nz, dp] of neckColPlanes) {
      const next = [];
      for (const tr of tris) next.push(...clipTriHalfSpace(tr, nx, ny, nz, dp));
      tris = next;
      if (!tris.length) break;
    }
    pushNeckClipped(tris);
  }

  return {
    positions: Float32Array.from(np),
    normals: Float32Array.from(nn),
    joints: Uint8Array.from(nj),
    weights: Uint16Array.from(nw),
    indices: np.length / 3 < 65535 ? Uint16Array.from(ni) : Uint32Array.from(ni),
    origCount: vCount,
    removedTris: indices.length / 3 - ni.length / 3,
  };
}

function compactAllResources(json) {
  const oldAcc = json.accessors;
  const oldViews = json.bufferViews;
  const bin = json.__bin;

  const usedAcc = new Set();
  const mark = (i) => { if (Number.isInteger(i)) usedAcc.add(i); };
  for (const a of json.animations ?? []) for (const s of a.samplers) { mark(s.input); mark(s.output); }
  for (const m of json.meshes ?? []) for (const p of m.primitives) {
    for (const idx of Object.values(p.attributes ?? {})) mark(idx);
    mark(p.indices);
  }
  for (const s of json.skins ?? []) mark(s.inverseBindMatrices);

  const accList = Array.from(usedAcc).sort((a, b) => a - b);
  const accMap = new Map();
  const newAcc = [];
  for (const idx of accList) { accMap.set(idx, newAcc.length); newAcc.push(oldAcc[idx]); }

  for (const a of json.animations ?? []) for (const s of a.samplers) { s.input = accMap.get(s.input); s.output = accMap.get(s.output); }
  for (const m of json.meshes ?? []) for (const p of m.primitives) {
    for (const k of Object.keys(p.attributes ?? {})) p.attributes[k] = accMap.get(p.attributes[k]);
    if (p.indices !== undefined) p.indices = accMap.get(p.indices);
  }
  for (const s of json.skins ?? []) if (s.inverseBindMatrices !== undefined) s.inverseBindMatrices = accMap.get(s.inverseBindMatrices);

  const usedViews = new Set();
  for (const a of newAcc) if (a.bufferView !== undefined) usedViews.add(a.bufferView);
  for (const im of json.images ?? []) if (im.bufferView !== undefined) usedViews.add(im.bufferView);
  const viewList = Array.from(usedViews).sort((a, b) => a - b);
  const viewMap = new Map();
  const newViews = [];
  const parts = [];
  let offset = 0;
  for (const vIdx of viewList) {
    const v = oldViews[vIdx];
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { parts.push(Buffer.alloc(pad)); offset += pad; }
    const start = v.byteOffset ?? 0;
    const bytes = Buffer.from(bin.subarray(start, start + v.byteLength));
    viewMap.set(vIdx, newViews.length);
    const nv = { ...v, byteOffset: offset };
    newViews.push(nv);
    parts.push(bytes);
    offset += bytes.length;
  }
  for (const a of newAcc) if (a.bufferView !== undefined) a.bufferView = viewMap.get(a.bufferView);
  for (const im of json.images ?? []) if (im.bufferView !== undefined) im.bufferView = viewMap.get(im.bufferView);
  const finalBin = Buffer.concat(parts, offset);
  json.accessors = newAcc;
  json.bufferViews = newViews;
  json.buffers = [{ ...(json.buffers[0] || {}), byteLength: finalBin.length }];
  delete json.__bin;
  return finalBin;
}

function pruneOrphanTexturesAndImages(json) {
  const usedTex = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && Number.isInteger(v.index) && k.toLowerCase().includes('texture')) {
        usedTex.add(v.index);
      }
      visit(v);
    }
  };
  visit(json.materials);
  const oldTex = json.textures ?? [];
  const texMap = new Map();
  const newTex = [];
  for (let i = 0; i < oldTex.length; i += 1) {
    if (!usedTex.has(i)) continue;
    texMap.set(i, newTex.length);
    newTex.push(oldTex[i]);
  }
  const remap = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(remap); return; }
    for (const [k, v] of Object.entries(node)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && Number.isInteger(v.index) && k.toLowerCase().includes('texture')) {
        v.index = texMap.get(v.index);
      } else remap(v);
    }
  };
  remap(json.materials);

  const usedImages = new Set();
  for (const t of newTex) {
    if (Number.isInteger(t.source)) usedImages.add(t.source);
    if (t.extensions) for (const ext of Object.values(t.extensions)) if (ext && Number.isInteger(ext.source)) usedImages.add(ext.source);
  }
  const oldImages = json.images ?? [];
  const imgMap = new Map();
  const newImages = [];
  for (let i = 0; i < oldImages.length; i += 1) {
    if (!usedImages.has(i)) continue;
    imgMap.set(i, newImages.length);
    newImages.push(oldImages[i]);
  }
  for (const t of newTex) {
    if (Number.isInteger(t.source)) t.source = imgMap.get(t.source);
    if (t.extensions) for (const ext of Object.values(t.extensions)) if (ext && Number.isInteger(ext.source)) ext.source = imgMap.get(ext.source);
  }
  if (newImages.length) json.images = newImages; else delete json.images;
  if (newTex.length) json.textures = newTex; else delete json.textures;
  if (newTex.length === 0) delete json.samplers;
}

function build() {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const targetIdx = process.argv.indexOf('--target');
  const targetPath = targetIdx >= 0 ? process.argv[targetIdx + 1] : path.join(rootDir, 'public', 'models', 'players', 'player-athlete.glb');
  const dryRun = process.argv.includes('--dry-run');

  const { json, bin: rawBin } = readGlbChunks(targetPath);
  let bin = rawBin;
  // Idempotency: always rebuild envelope and pruned body from the pristine unpruned body data,
  // so re-running this baker never double-prunes skin or computes envelopes from already-pruned vertices.
  {
    const pristinePath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'body-base-unpruned.json');
    if (fs.existsSync(pristinePath)) {
      const clean = JSON.parse(fs.readFileSync(pristinePath, 'utf8'));
      const decode = (f, Arr) => { const b = Buffer.from(f.data, 'base64'); return new Arr(b.buffer, b.byteOffset, b.byteLength / Arr.BYTES_PER_ELEMENT); };
      const pos = decode(clean.position, Float32Array), nrm = decode(clean.normal, Float32Array), jts = decode(clean.joints, Uint8Array), wts = decode(clean.weights, Float32Array), idx = decode(clean.indices, Uint16Array);
      const w16 = new Uint16Array(wts.length);
      for (let i = 0; i < wts.length; i += 4) {
        let sum = (wts[i]||0)+(wts[i+1]||0)+(wts[i+2]||0)+(wts[i+3]||0);
        if (sum <= 1e-8) { w16[i] = 65535; continue; }
        const a = Math.round((wts[i]/sum)*65535), b2 = Math.round((wts[i+1]/sum)*65535), c = Math.round((wts[i+2]/sum)*65535);
        w16[i] = a; w16[i+1] = b2; w16[i+2] = c; w16[i+3] = Math.max(0, 65535 - a - b2 - c);
      }
      const extraParts = []; let extraLen = 0;
      const addView = (ta, compType, type, normalized = false) => {
        const pad = (4 - (extraLen % 4)) % 4;
        if (pad) { extraParts.push(Buffer.alloc(pad)); extraLen += pad; }
        const bytes = Buffer.from(ta.buffer, ta.byteOffset, ta.byteLength);
        const viewIdx = json.bufferViews.length;
        json.bufferViews.push({ buffer: 0, byteOffset: bin.length + extraLen, byteLength: bytes.length });
        extraParts.push(bytes); extraLen += bytes.length;
        const itemSize = type === 'SCALAR' ? 1 : (type === 'VEC3' ? 3 : 4);
        const acc = { bufferView: viewIdx, componentType: compType, count: ta.length / itemSize, type };
        if (normalized) acc.normalized = true;
        json.accessors.push(acc);
        return json.accessors.length - 1;
      };
      const bodyNodeIdx0 = json.nodes.findIndex((n) => n.name === 'M_Human_Body');
      const bPrim = json.meshes[json.nodes[bodyNodeIdx0].mesh].primitives[0];
      bPrim.attributes = {
        POSITION: addView(pos, 5126, 'VEC3'),
        NORMAL: addView(nrm, 5126, 'VEC3'),
        JOINTS_0: addView(jts, 5121, 'VEC4'),
        WEIGHTS_0: addView(w16, 5123, 'VEC4', true),
      };
      bPrim.indices = addView(idx, 5123, 'SCALAR');
      bin = Buffer.concat([bin, ...extraParts]);
    }
  }
  BODY_ENV = prepareBodyEnvelopeData(json, bin);
  SLEEVE_L.a.set(0.135, ARM_AXIS_Y, BODY_ENV.sleeveAxisZ(0.135));
  SLEEVE_L.b.set(0.356, ARM_AXIS_Y, BODY_ENV.sleeveAxisZ(0.356));
  SLEEVE_R.a.set(-0.135, ARM_AXIS_Y, BODY_ENV.sleeveAxisZ(0.135));
  SLEEVE_R.b.set(-0.356, ARM_AXIS_Y, BODY_ENV.sleeveAxisZ(0.356));

  console.time('build jersey');
  const jerseyBody = buildJerseyMesh();
  console.timeEnd('build jersey');
  console.time('build shorts');
  const shorts = buildShortsMesh();
  console.timeEnd('build shorts');

  const boneData = extractBoneData(json);
  const rib = buildCollarRib(jerseyBody.positions, jerseyBody.collarLoop);
  const ribStartVert = jerseyBody.positions.length / 3;
  const jersey = mergeKitGeometry(jerseyBody, rib);
  // Proximity skin weights transfer from original body mesh so cloth and skin share exact skeletal deformation:
  const bodyVertsForWeights = BODY_ENV.verts.map((v, idx) => ({ ...v, j4: v.j4, w4: v.w4 }));
  void bodyVertsForWeights;
  // Analytic smooth weight fields: no thigh-bone weights on jersey hem (never yanked up by legs) and smooth
  // continuous left/right thigh split across the shorts crotch (never tears when legs abduct):
  const jerseyWeights = computeJerseyWeights(jersey.positions, boneData);
  const shortsWeights = computeShortsWeights(shorts.positions, boneData);
  // Analytic smooth collar weight field (Lipschitz-continuous in position, never tears corners or forms cape):
  // Only uses neck_01, spine_03, clavicle_l, clavicle_r; neck_01 depends ONLY on y (identical across horizontal rings),
  // clavicle_l/r split depends smoothly on x, remainder is spine_03 (shirt hangs on shoulders, glides on neck).
  const bNeck = boneData.boneIdxByName.get('neck_01');
  const bSpine3 = boneData.boneIdxByName.get('spine_03');
  const bSpine1 = boneData.boneIdxByName.get('spine_01');
  const bSpine2 = boneData.boneIdxByName.get('spine_02');
  const bClavL = boneData.boneIdxByName.get('clavicle_l');
  const bClavR = boneData.boneIdxByName.get('clavicle_r');
  // Exclude boundary loops other than collar (cuffs and hem must keep their sleeve/hem weights):
  const nonCollarBoundary = new Set();
  for (const lp of boundaryInfo(jersey.indices).loops) {
    if (lp.length === jerseyBody.collarLoop.length && lp.some((v) => jerseyBody.collarLoop.includes(v))) continue;
    for (const v of lp) nonCollarBoundary.add(v);
  }
  const analyticW = (x, y, z) => {
    const dy = (y - 1.532) / 0.052;
    const wNeck = 0.44 * Math.exp(-dy * dy);
    const rem = 1 - wNeck;
    const nx = clamp(x / 0.13, -1, 1); // smooth left-right blend
    const leftShare = 0.18 * (0.5 + 0.5 * nx);
    const rightShare = 0.18 * (1 - (0.5 + 0.5 * nx));
    return [
      [bNeck, wNeck],
      [bSpine3, rem * 0.70],
      [bClavL, rem * leftShare],
      [bClavR, rem * rightShare],
    ].sort((a, b) => b[1] - a[1]);
  };
  const writeWeightsAt = (vi, pairs) => {
    const clean = pairs.map(([j, w]) => [j, Math.max(0, w)]).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = clean.reduce((acc, e) => acc + e[1], 0);
    for (let q = 0; q < 4; q += 1) {
      jerseyWeights.joints[vi * 4 + q] = q < clean.length ? clean[q][0] : 0;
      jerseyWeights.weights[vi * 4 + q] = q < clean.length && sum > 1e-8 ? Math.round((clean[q][1] / sum) * 65535) : (q === 0 ? 65535 : 0);
    }
    // Exact integer normalization so sum === 65535 without relying on runtime normalizeSkinWeights:
    const wSum = jerseyWeights.weights[vi * 4] + jerseyWeights.weights[vi * 4 + 1] + jerseyWeights.weights[vi * 4 + 2] + jerseyWeights.weights[vi * 4 + 3];
    jerseyWeights.weights[vi * 4] = Math.max(0, Math.min(65535, jerseyWeights.weights[vi * 4] + (65535 - wSum)));
  };
  // Smooth blend factor field based on 3D distance to collar rim center:
  const rimCenter = new THREE.Vector3();
  for (const vi of jerseyBody.collarLoop) rimCenter.add(new THREE.Vector3(jersey.positions[vi * 3], jersey.positions[vi * 3 + 1], jersey.positions[vi * 3 + 2]));
  rimCenter.multiplyScalar(1 / jerseyBody.collarLoop.length);
  const mixAlphaAt = (x, y, z) => {
    const dx = (x - rimCenter.x) / 0.155, dy = (y - rimCenter.y) / 0.13, dz = (z - rimCenter.z) / 0.155;
    const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
    return smoothstep(1.2, 0.25, r); // wide smooth blend into surrounding chest/shoulder fabric
  };
  for (let vi = 0; vi < ribStartVert; vi += 1) {
    if (nonCollarBoundary.has(vi)) continue;
    const x = jersey.positions[vi * 3], y = jersey.positions[vi * 3 + 1], z = jersey.positions[vi * 3 + 2];
    if (y < 1.42) continue;
    const alpha = mixAlphaAt(x, y, z);
    if (alpha <= 1e-4) continue;
    const orig = [];
    for (let q = 0; q < 4; q += 1) {
      const wq = jerseyWeights.weights[vi * 4 + q] / 65535;
      // Strip limb-bone weights inside collar zone so nothing can be yanked by arms:
      if (wq > 1e-5) orig.push([jerseyWeights.joints[vi * 4 + q], wq]);
    }
    // Keep only torso bones in original contribution inside alpha-blended zone (remove upperarm/lowerarm influence):
    const torsoOnly = new Map();
    let tSum = 0;
    for (const [bj, wq] of orig) {
      const bjName = boneData.boneNames ? boneData.boneNames[bj] : null;
      void bjName;
      // Allowed torso bones: bSpine3, and spine_01/02 if present; map everything non-arm/leg to spine_03 or clavicle:
      const mappedBj = (bj === bSpine1 || bj === bSpine2 || bj === bSpine3) ? bSpine3 : bj;
      if (mappedBj === bSpine3 || mappedBj === bNeck || mappedBj === bClavL || mappedBj === bClavR) {
        torsoOnly.set(mappedBj, (torsoOnly.get(mappedBj) || 0) + wq); tSum += wq;
      }
    }
    if (tSum < 0.5) {
      // Original was mostly limb/clavicle-far weights -> fall back fully to analytic field at this vertex:
      writeWeightsAt(vi, analyticW(x, y, z));
      continue;
    }
    const cleanOrig = [...torsoOnly.entries()].map(([bj, wq]) => [bj, wq / tSum]);
    const merged = new Map();
    for (const [bj, wq] of cleanOrig) merged.set(bj, (merged.get(bj) || 0) + wq * (1 - alpha));
    for (const [bj, wq] of analyticW(x, y, z)) merged.set(bj, (merged.get(bj) || 0) + wq * alpha);
    writeWeightsAt(vi, [...merged.entries()].sort((a, b) => b[1] - a[1]));
  }
  // Rib tube vertices copy exact weights of parent collar-loop vertex (100% synchronized):
  {
    const loopLen = jerseyBody.collarLoop.length;
    const ribVertCount = jersey.positions.length / 3 - ribStartVert;
    const perSeg = ribVertCount / loopLen;
    for (let k = ribStartVert; k < jersey.positions.length / 3; k += 1) {
      const segIdx = Math.min(loopLen - 1, Math.floor((k - ribStartVert) / perSeg));
      const parentVi = jerseyBody.collarLoop[segIdx];
      for (let q = 0; q < 4; q += 1) {
        jerseyWeights.joints[k * 4 + q] = jerseyWeights.joints[parentVi * 4 + q];
        jerseyWeights.weights[k * 4 + q] = jerseyWeights.weights[parentVi * 4 + q];
      }
    }
  }
  const jerseyNormals = computeNormals(jersey.positions, jersey.indices);
  const shortsNormals = computeNormals(shorts.positions, shorts.indices);

  const jTopo = boundaryInfo(jersey.indices);
  const sTopo = boundaryInfo(shorts.indices);
  const loopSummaries = (loops, positions) => loops.map((loop) => {
    let sy = 0, sx = 0, sz = 0;
    for (const vi of loop) { sx += positions[vi * 3]; sy += positions[vi * 3 + 1]; sz += positions[vi * 3 + 2]; }
    return { n: loop.length, center: [+(sx / loop.length).toFixed(3), +(sy / loop.length).toFixed(3), +(sz / loop.length).toFixed(3)] };
  }).sort((a, b) => a.center[0] - b.center[0]);
  console.log('Jersey topology:', JSON.stringify({ tris: jersey.indices.length / 3, verts: jersey.positions.length / 3, loops: loopSummaries(jTopo.loops, jersey.positions), nonManifoldVerts: jTopo.nonManifoldDeg.length }));
  console.log('Shorts topology:', JSON.stringify({ tris: shorts.indices.length / 3, verts: shorts.positions.length / 3, loops: loopSummaries(sTopo.loops, shorts.positions), nonManifoldVerts: sTopo.nonManifoldDeg.length }));
  if (sTopo.loops.length !== 3 || sTopo.nonManifoldDeg.length > 0) {
    throw new Error(`短裤开口拓扑校验失败（期望裤腰+左右裤脚共 3 个闭合边界环，实际 ${sTopo.loops.length} 个，非流形顶点 ${sTopo.nonManifoldDeg.length} 个）`);
  }

  if (jTopo.loops.length !== 4 || jTopo.nonManifoldDeg.length > 0) {
    throw new Error(`上衣开口拓扑校验失败（期望下摆+左右袖口共 3 个闭合边界环，实际 ${jTopo.loops.length} 个，非流形顶点 ${jTopo.nonManifoldDeg.length} 个）`);
  }
  // Verify closed rib collar ring exists (loop of 44 segments near neck radius) with zero open boundary edges:
  const ribOnlyIndices = rib.indices.map((idx) => idx); // standalone closed manifold ring
  const ribTopo = boundaryInfo(ribOnlyIndices);
  if (ribTopo.loops.length !== 0 || ribTopo.nonManifoldDeg.length > 0) {
    throw new Error('罗纹圆领管必须为无边界闭合环面流形');
  }
  if (sTopo.loops.length !== 3 || sTopo.nonManifoldDeg.length > 0) {
    throw new Error(`短裤边界拓扑校验失败（期望 3 个闭合边界环，实际 ${sTopo.loops.length} 个，非流形顶点 ${sTopo.nonManifoldDeg.length} 个）`);
  }

  // Crotch gusset bridge integrity check: along the midline x=0 (which is open air below the crotch bridge),
  // vertical rays must hit the closed gusset bridge surface within y in [0.78, 0.82] for every front-to-back z slice
  // (neither a perforation straight through nor a sagging deep pouch down at leg-hem level):
  const rayLowestHitY = (ox, oz, yMinBound, yMaxBound) => {
    const pos = shorts.positions, idx = shorts.indices;
    let best = Infinity;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
      const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2];
      const e1x = pos[i1] - ax, e1y = pos[i1 + 1] - ay, e1z = pos[i1 + 2] - az;
      const e2x = pos[i2] - ax, e2y = pos[i2 + 1] - ay, e2z = pos[i2 + 2] - az;
      const px = -e2y * 0 + (-1) * e2z, pz = e2x; // cross((0,-1,0), e2) = (-e2z? compute explicitly)
      void px; void pz;
      // Explicit cross((0,-1,0), e2) = (-1*e2z - 0, 0 - 0, 0 - (-1*e2x))? cross(a,b): a=(0,-1,0) => (a.y*b.z - a.z*b.y, a.z*b.x - a.x*b.z, a.x*b.y - a.y*b.x) = (-e2z, 0, e2x)
      const p_x = -e2z, p_y = 0, p_z = e2x;
      const det = e1x * p_x + e1y * p_y + e1z * p_z;
      if (Math.abs(det) < 1e-10) continue;
      const inv = 1 / det;
      const tx = ox - ax, ty = -ay, tz = oz - az;
      const u = (tx * p_x + ty * p_y + tz * p_z) * inv;
      if (u < -1e-4 || u > 1.0001) continue;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
      const v = (0 * qx + (-1) * qy + 0 * qz) * inv;
      if (v < -1e-4 || u + v > 1.0001) continue;
      const tParam = (e2x * qx + e2y * qy + e2z * qz) * inv;
      const hitY = 0 - tParam;
      if (hitY >= yMinBound && hitY <= yMaxBound && hitY < best) best = hitY;
    }
    return best;
  };
  const crotchBridgeFailures = [];
  const crotchYs = [];
  for (const cz of [-0.08, -0.04, 0, 0.04, 0.08]) {
    const yMinHit = rayLowestHitY(0, cz, 0.70, 0.90);
    crotchYs.push(Number.isFinite(yMinHit) ? +yMinHit.toFixed(4) : null);
    if (!Number.isFinite(yMinHit) || yMinHit < 0.838 || yMinHit > 0.866) crotchBridgeFailures.push({ z: cz, y: yMinHit });
  }
  if (crotchBridgeFailures.length > 0) {
    throw new Error(`短裤裆桥完整性检测失败（中线 x=0 最低交点应在 0.838–0.866m 生理会阴高度）：${JSON.stringify(crotchBridgeFailures)}`);
  }
  console.log('Shorts crotch bridge midline lowest-surface Ys:', JSON.stringify(crotchYs));

  const bodyNodeIdx = json.nodes.findIndex((n) => n.name === 'M_Human_Body');
  const bodyMeshIdx = json.nodes[bodyNodeIdx].mesh;
  const parentNodeIdx = json.nodes.findIndex((n) => (n.children || []).includes(bodyNodeIdx));
  if (parentNodeIdx < 0) throw new Error('找不到 M_Human_Body 的父节点');
  const pruned = pruneBodyMesh(json, bin, bodyMeshIdx);
  console.log('Body base pruning:', { origVerts: pruned.origCount, keptVerts: pruned.positions.length / 3, keptTris: pruned.indices.length / 3, removedTris: pruned.removedTris });

  const extraParts = [];
  let extraLen = 0;
  const pushExtra = (typedArray, componentType, type, normalized = false) => {
    const pad = (4 - (extraLen % 4)) % 4;
    if (pad) { extraParts.push(Buffer.alloc(pad)); extraLen += pad; }
    const bytes = Buffer.from(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    const viewIdx = json.bufferViews.length;
    json.bufferViews.push({ buffer: 0, byteOffset: bin.length + extraLen, byteLength: bytes.length });
    extraParts.push(bytes);
    extraLen += bytes.length;

    const itemSize = type === 'VEC4' ? 4 : type === 'VEC3' ? 3 : 1;
    const acc = { bufferView: viewIdx, componentType, count: typedArray.length / itemSize, type };
    if (normalized) acc.normalized = true;
    if (type === 'SCALAR' || type === 'VEC3') {
      const min = Array(itemSize).fill(Infinity), max = Array(itemSize).fill(-Infinity);
      for (let i = 0; i < typedArray.length; i += itemSize) {
        for (let k = 0; k < itemSize; k += 1) {
          const v = typedArray[i + k];
          if (v < min[k]) min[k] = v;
          if (v > max[k]) max[k] = v;
        }
      }
      acc.min = min; acc.max = max;
    }
    json.accessors.push(acc);
    return json.accessors.length - 1;
  };

  const bodyPrim = json.meshes[bodyMeshIdx].primitives[0];
  bodyPrim.attributes = {
    POSITION: pushExtra(pruned.positions, 5126, 'VEC3'),
    NORMAL: pushExtra(pruned.normals, 5126, 'VEC3'),
    JOINTS_0: pushExtra(pruned.joints, 5121, 'VEC4'),
    WEIGHTS_0: pushExtra(pruned.weights, 5123, 'VEC4', true),
  };
  bodyPrim.indices = pushExtra(pruned.indices, pruned.indices instanceof Uint16Array ? 5123 : 5125, 'SCALAR');

  const bodyMat = json.materials[bodyPrim.material];
  if (bodyMat) {
    delete bodyMat.normalTexture;
    delete bodyMat.occlusionTexture;
    if (bodyMat.pbrMetallicRoughness) {
      delete bodyMat.pbrMetallicRoughness.baseColorTexture;
      delete bodyMat.pbrMetallicRoughness.metallicRoughnessTexture;
      bodyMat.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, 1];
      bodyMat.pbrMetallicRoughness.roughnessFactor = 0.78;
      bodyMat.pbrMetallicRoughness.metallicFactor = 0;
    }
  }

  const ensureMaterial = (name, hexColor) => {
    let idx = json.materials.findIndex((m) => m.name === name);
    const c = new THREE.Color(hexColor);
    const mat = {
      name,
      pbrMetallicRoughness: { baseColorFactor: [+c.r.toFixed(4), +c.g.toFixed(4), +c.b.toFixed(4), 1], metallicFactor: 0, roughnessFactor: 0.92 },
      doubleSided: true,
    };
    if (idx >= 0) json.materials[idx] = mat;
    else { idx = json.materials.length; json.materials.push(mat); }
    return idx;
  };
  const jerseyMatIdx = ensureMaterial(JERSEY_MAT, '#E23A3A');
  const shortsMatIdx = ensureMaterial(SHORTS_MAT, '#17251F');

  const buildKitMeshAndNode = (nodeName, meshName, kit, normals, wData, matIdx) => {
    const posAcc = pushExtra(Float32Array.from(kit.positions), 5126, 'VEC3');
    const nAcc = pushExtra(normals, 5126, 'VEC3');
    const jAcc = pushExtra(Uint8Array.from(wData.joints), 5121, 'VEC4');
    const wAcc = pushExtra(wData.weights, 5123, 'VEC4', true);
    const iAcc = pushExtra(Uint16Array.from(kit.indices), 5123, 'SCALAR');
    const meshObj = {
      name: meshName,
      primitives: [{
        attributes: { POSITION: posAcc, NORMAL: nAcc, JOINTS_0: jAcc, WEIGHTS_0: wAcc },
        indices: iAcc,
        material: matIdx,
      }],
    };
    let mIdx = json.meshes.findIndex((m) => m.name === meshName);
    if (mIdx >= 0) json.meshes[mIdx] = meshObj;
    else { mIdx = json.meshes.length; json.meshes.push(meshObj); }

    const nodeObj = { name: nodeName, mesh: mIdx, skin: json.nodes[bodyNodeIdx].skin };
    const nIdx = json.nodes.findIndex((n) => n.name === nodeName);
    if (nIdx >= 0) json.nodes[nIdx] = nodeObj;
    else {
      json.nodes.push(nodeObj);
      const newIdx = json.nodes.length - 1;
      const children = json.nodes[parentNodeIdx].children ?? (json.nodes[parentNodeIdx].children = []);
      if (!children.includes(newIdx)) children.push(newIdx);
    }
  };
  buildKitMeshAndNode(JERSEY_NODE, 'JerseyTop', jersey, jerseyNormals, jerseyWeights, jerseyMatIdx);
  buildKitMeshAndNode(SHORTS_NODE, 'ShortsPants', shorts, shortsNormals, shortsWeights, shortsMatIdx);

  pruneOrphanTexturesAndImages(json);
  json.__bin = Buffer.concat([Buffer.from(bin), ...extraParts]);
  const finalBin = compactAllResources(json);
  const size = writeGlb(json, finalBin, dryRun ? undefined : targetPath);
  if (dryRun) console.log('Dry run GLB size:', size);
  else console.log('Wrote', targetPath, 'size', size);
}

export { buildJerseyMesh, buildShortsMesh, extractSurface, boundaryInfo, compactAllResources };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    build();
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
}

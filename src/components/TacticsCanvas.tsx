import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  createPlayerModel,
  disposePlayerTemplate,
  GOALKEEPER_KIT,
  loadPlayerTemplate,
  updatePlayerAnimations,
  type PlayerTemplate,
} from '@/lib/player-model';
import { createGoal, createGoalNetMaterial } from '@/lib/goal-model';
import { BALL_GROUND_Y, ballFlightArcPreviewPoints, updateBallRolling } from '@/lib/ball-motion';
import { PHYSICAL_PLAYER_HEIGHT_M, actorHeadingAt } from '@/lib/player-motion';
import { createContactEvaluator, measureCueContactWithGroups, type CueContactReport } from '@/lib/action-contact';
import {
  actorPointAt,
  clampTacticPoint,
  TACTIC_PITCHES,
  tacticTeamColor,
  waypointHeight,
  type TacticActor,
  type TacticPoint,
  type TacticScenario,
} from '@/lib/tactics';

export type TacticsTool = 'select' | 'add-attack' | 'add-defense' | 'add-goalkeeper' | 'add-ball';

interface TacticsCanvasProps {
  scenario: TacticScenario;
  currentTime: number;
  selectedId: string | null;
  tool: TacticsTool;
  onSelectActor: (id: string | null) => void;
  onMoveActor: (id: string, point: TacticPoint) => void;
  onMoveWaypoint: (id: string, time: number, point: TacticPoint) => void;
  onAddAt: (tool: Exclude<TacticsTool, 'select'>, point: TacticPoint) => void;
  focusRequest?: TacticsFocusRequest | null;
  onContactReportsChange?: (reports: CueContactReport[]) => void;
}

export interface TacticsFocusRequest {
  x: number;
  z: number;
  radius: number;
  seq: number;
}

interface ActorDragState {
  kind: 'actor';
  actorId: string;
  pointerId: number;
  offsetX: number;
  offsetZ: number;
}

interface WaypointDragState {
  kind: 'waypoint';
  actorId: string;
  time: number;
  pointerId: number;
  offsetX: number;
  offsetZ: number;
}

type DragState = ActorDragState | WaypointDragState;

interface CanvasHandlers {
  onSelectActor: (id: string | null) => void;
  onMoveActor: (id: string, point: TacticPoint) => void;
  onMoveWaypoint: (id: string, time: number, point: TacticPoint) => void;
  onAddAt: (tool: Exclude<TacticsTool, 'select'>, point: TacticPoint) => void;
}

interface WaypointHandle {
  actorId: string;
  time: number;
  group: THREE.Group;
}

const FIELD_LINE_Y = 0.075;
const PLAYER_Y = 0.09;

function disposeMaterial(material: THREE.Material | THREE.Material[] | undefined) {
  if (!material) return;
  if (Array.isArray(material)) {
    material.forEach(disposeMaterial);
    return;
  }
  if (material.userData?.keepTextures !== true) {
    const withTextures = material as THREE.Material & Record<string, unknown>;
    for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'alphaMap', 'emissiveMap']) {
      const texture = withTextures[key];
      if (texture && typeof (texture as THREE.Texture).dispose === 'function') {
        (texture as THREE.Texture).dispose();
      }
    }
  }
  material.dispose();
}

function disposeTree(root: THREE.Object3D) {
  root.traverse((object) => {
    const renderable = object as THREE.Object3D & {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
    };
    if (renderable.geometry?.userData?.shared !== true) renderable.geometry?.dispose();
    disposeMaterial(renderable.material);
  });
  root.clear();
}

function addLineRect(
  parent: THREE.Object3D,
  cx: number,
  cz: number,
  sizeX: number,
  sizeZ: number,
  material: THREE.Material,
  y = FIELD_LINE_Y,
) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(sizeX, sizeZ), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(cx, y, cz);
  mesh.renderOrder = 1;
  parent.add(mesh);
  return mesh;
}

function addArcRibbon(
  parent: THREE.Object3D,
  cx: number,
  cz: number,
  radius: number,
  startAngle: number,
  angleLength: number,
  thickness: number,
  material: THREE.Material,
  y = FIELD_LINE_Y,
) {
  const segments = Math.max(8, Math.ceil(Math.abs(angleLength) * 28));
  const positions: number[] = [];
  const indices: number[] = [];
  const inner = Math.max(0.01, radius - thickness / 2);
  const outer = radius + thickness / 2;
  for (let index = 0; index <= segments; index += 1) {
    const angle = startAngle + (angleLength * index) / segments;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    positions.push(cx + cos * inner, y, cz + sin * inner);
    positions.push(cx + cos * outer, y, cz + sin * outer);
  }
  for (let index = 0; index < segments; index += 1) {
    const a = index * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, c, b, d, c);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 1;
  parent.add(mesh);
}

function buildPitch(mode: TacticScenario['mode']): THREE.Group {
  const pitch = TACTIC_PITCHES[mode];
  const group = new THREE.Group();
  group.name = 'pitch-field';
  const length = pitch.length;
  const width = pitch.width;
  const isFutsal = mode === 'futsal';
  const stripeColors = isFutsal ? ['#0D4268', '#0B3B5C'] : ['#155B42', '#19664B'];
  const stripeCount = isFutsal ? 10 : 18;
  const stripeLength = length / stripeCount;
  const stripeMaterials = stripeColors.map(
    (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.94, metalness: 0 }),
  );
  for (let index = 0; index < stripeCount; index += 1) {
    const stripe = new THREE.Mesh(
      new THREE.PlaneGeometry(stripeLength, width),
      stripeMaterials[index % stripeMaterials.length],
    );
    stripe.rotation.x = -Math.PI / 2;
    stripe.position.set(-length / 2 + stripeLength * (index + 0.5), 0.015, 0);
    stripe.receiveShadow = true;
    group.add(stripe);
  }

  const surround = new THREE.Mesh(
    new THREE.BoxGeometry(length + 6, 0.55, width + 6),
    new THREE.MeshStandardMaterial({ color: isFutsal ? '#071D30' : '#061F17', roughness: 0.98 }),
  );
  surround.position.y = -0.3;
  surround.receiveShadow = true;
  group.add(surround);

  const lineMaterial = new THREE.MeshBasicMaterial({
    color: '#F7F4EA',
    transparent: true,
    opacity: isFutsal ? 0.86 : 0.82,
    side: THREE.DoubleSide,
  });
  const thickness = isFutsal ? 0.08 : 0.12;
  addLineRect(group, 0, width / 2, length + thickness, thickness, lineMaterial);
  addLineRect(group, 0, -width / 2, length + thickness, thickness, lineMaterial);
  addLineRect(group, -length / 2, 0, thickness, width + thickness, lineMaterial);
  addLineRect(group, length / 2, 0, thickness, width + thickness, lineMaterial);
  addLineRect(group, 0, 0, thickness, width, lineMaterial);

  const centerRing = new THREE.Mesh(
    new THREE.RingGeometry(pitch.centerCircle - thickness / 2, pitch.centerCircle + thickness / 2, 96),
    lineMaterial,
  );
  centerRing.rotation.x = -Math.PI / 2;
  centerRing.position.y = FIELD_LINE_Y;
  centerRing.renderOrder = 1;
  group.add(centerRing);
  const centerSpot = new THREE.Mesh(new THREE.CircleGeometry(thickness * 1.25, 24), lineMaterial);
  centerSpot.rotation.x = -Math.PI / 2;
  centerSpot.position.y = FIELD_LINE_Y;
  group.add(centerSpot);

  const addSpot = (x: number, z: number, radius = thickness * 1.2) => {
    const spot = new THREE.Mesh(new THREE.CircleGeometry(radius, 20), lineMaterial);
    spot.rotation.x = -Math.PI / 2;
    spot.position.set(x, FIELD_LINE_Y, z);
    group.add(spot);
  };

  if (!isFutsal) {
    const penDepth = pitch.penaltyAreaDepth;
    const penWidth = pitch.penaltyAreaWidth;
    const goalDepth = pitch.goalAreaDepth;
    const goalWidth = pitch.goalAreaWidth;
    for (const side of [-1, 1] as const) {
      const goalLine = side * (length / 2);
      const penFront = goalLine - side * penDepth;
      const goalFront = goalLine - side * goalDepth;
      addLineRect(group, penFront, 0, thickness, penWidth, lineMaterial);
      addLineRect(group, (goalLine + penFront) / 2, penWidth / 2, penDepth, thickness, lineMaterial);
      addLineRect(group, (goalLine + penFront) / 2, -penWidth / 2, penDepth, thickness, lineMaterial);
      addLineRect(group, goalFront, 0, thickness, goalWidth, lineMaterial);
      addLineRect(group, (goalLine + goalFront) / 2, goalWidth / 2, goalDepth, thickness, lineMaterial);
      addLineRect(group, (goalLine + goalFront) / 2, -goalWidth / 2, goalDepth, thickness, lineMaterial);
      const spotX = goalLine - side * pitch.penaltySpot;
      addSpot(spotX, 0);
      const halfAngle = Math.acos(Math.max(-1, Math.min(1, (penDepth - pitch.penaltySpot) / pitch.centerCircle)));
      if (side === -1) {
        addArcRibbon(group, spotX, 0, pitch.centerCircle, -halfAngle, halfAngle * 2, thickness, lineMaterial);
      } else {
        addArcRibbon(
          group,
          spotX,
          0,
          pitch.centerCircle,
          Math.PI - halfAngle,
          halfAngle * 2,
          thickness,
          lineMaterial,
        );
      }
    }
  } else {
    const halfGoal = pitch.goalWidth / 2;
    const arcRadius = pitch.penaltyAreaDepth;
    for (const side of [-1, 1] as const) {
      const goalLine = side * (length / 2);
      const front = goalLine - side * arcRadius;
      if (side === -1) {
        addArcRibbon(group, goalLine, -halfGoal, arcRadius, -Math.PI / 2, Math.PI / 2, thickness, lineMaterial);
        addArcRibbon(group, goalLine, halfGoal, arcRadius, 0, Math.PI / 2, thickness, lineMaterial);
      } else {
        addArcRibbon(group, goalLine, -halfGoal, arcRadius, Math.PI, Math.PI / 2, thickness, lineMaterial);
        addArcRibbon(group, goalLine, halfGoal, arcRadius, Math.PI / 2, Math.PI / 2, thickness, lineMaterial);
      }
      addLineRect(group, front, 0, thickness, halfGoal * 2, lineMaterial);
      addSpot(goalLine - side * 6, 0);
      addSpot(goalLine - side * 10, 0, thickness * 0.9);
    }
  }

  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      const start =
        sx < 0 ? (sz < 0 ? 0 : -Math.PI / 2) : sz < 0 ? Math.PI / 2 : Math.PI;
      addArcRibbon(
        group,
        sx * (length / 2),
        sz * (width / 2),
        pitch.cornerArc,
        start,
        Math.PI / 2,
        thickness,
        lineMaterial,
      );
    }
  }

  const goalFrameMaterial = new THREE.MeshStandardMaterial({
    color: '#FFFFFF',
    roughness: 0.3,
    metalness: 0.1,
  });
  const goalSupportMaterial = new THREE.MeshStandardMaterial({
    color: '#E3E9E7',
    roughness: 0.38,
    metalness: 0.18,
  });
  const goalCounterweightMaterial = new THREE.MeshStandardMaterial({
    color: '#364248',
    roughness: 0.66,
    metalness: 0.16,
  });
  const goalMaterials = {
    frame: goalFrameMaterial,
    support: goalSupportMaterial,
    counterweight: goalCounterweightMaterial,
    net: createGoalNetMaterial(),
  };
  createGoal(group, -1, pitch, goalMaterials);
  createGoal(group, 1, pitch, goalMaterials);

  return group;
}

function drawFootballTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = '#F7F4EA';
    context.fillRect(0, 0, 512, 256);
    context.strokeStyle = 'rgba(40, 52, 46, 0.42)';
    context.lineWidth = 2.2;
    context.fillStyle = '#17231D';
    const drawPentagon = (cx: number, cy: number, radius: number, rotation = 0) => {
      context.beginPath();
      for (let index = 0; index < 5; index += 1) {
        const angle = rotation + (Math.PI * 2 * index) / 5;
        const x = cx + Math.cos(angle) * radius;
        const y = cy + Math.sin(angle) * radius;
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      }
      context.closePath();
      context.fill();
      context.stroke();
    };
    const patches: Array<[number, number, number, number]> = [
      [64, 48, 24, -Math.PI / 2],
      [220, 44, 25, -Math.PI / 2],
      [380, 52, 24, -Math.PI / 2],
      [140, 128, 30, 0.1],
      [300, 132, 30, 0.35],
      [462, 128, 29, -0.2],
      [60, 210, 24, Math.PI / 2],
      [226, 212, 25, Math.PI / 2],
      [392, 204, 24, Math.PI / 2],
    ];
    // 连接黑色五边形的接缝线让旋转轨迹更易辨识。
    for (let i = 0; i < patches.length; i += 1) {
      const [x1, y1] = patches[i];
      for (let j = i + 1; j < patches.length; j += 1) {
        const [x2, y2] = patches[j];
        const d = Math.hypot(x2 - x1, y2 - y1);
        if (d < 185) {
          context.beginPath();
          context.moveTo(x1, y1);
          context.lineTo(x2, y2);
          context.stroke();
        }
      }
    }
    for (const [cx, cy, radius, rotation] of patches) drawPentagon(cx, cy, radius, rotation);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function drawNumberTexture(number: number, color: string, isGoalkeeper = false): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  if (context) {
    context.clearRect(0, 0, 128, 128);
    context.fillStyle = color;
    context.beginPath();
    context.arc(64, 64, 57, 0, Math.PI * 2);
    context.fill();
    context.lineWidth = isGoalkeeper ? 9 : 6;
    context.strokeStyle = isGoalkeeper ? GOALKEEPER_KIT.gloves : 'rgba(255,255,255,0.92)';
    context.stroke();
    context.fillStyle = '#081C15';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    if (isGoalkeeper) {
      context.font = '700 52px "Barlow Condensed", "Arial Narrow", Arial, sans-serif';
      context.fillText(String(number), 64, 55);
      context.font = '800 23px "Barlow Condensed", "Arial Narrow", Arial, sans-serif';
      context.fillText('GK', 64, 101);
    } else {
      context.font = '700 66px "Barlow Condensed", "Arial Narrow", Arial, sans-serif';
      context.fillText(String(number), 64, 69);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function addPlayerOverlay(
  group: THREE.Group,
  actor: TacticActor,
  scale: number,
  accent: string,
) {
  void scale; // 叠加牌、选中光环与拾取胶囊使用与真实人体（1.86m）一致的物理米尺寸。
  const overlayScale = PHYSICAL_PLAYER_HEIGHT_M / 1.86;
  const teamColor = tacticTeamColor(actor.team);
  const hitProxy = new THREE.Mesh(
    new THREE.CylinderGeometry(0.46 * overlayScale, 0.46 * overlayScale, 2.0 * overlayScale, 8),
    new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    }),
  );
  hitProxy.position.y = 1.0 * overlayScale;
  hitProxy.userData.hitProxy = true;
  group.add(hitProxy);

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.48 * overlayScale, 0.6 * overlayScale, 48),
    new THREE.MeshBasicMaterial({
      color: accent,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.075;
  ring.visible = false;
  ring.renderOrder = 3;
  group.add(ring);
  group.userData.selectionRing = ring;

  const isGoalkeeper = actor.kind === 'player' && actor.isGoalkeeper === true;
  const labelMaterial = new THREE.SpriteMaterial({
    map: drawNumberTexture(actor.number, teamColor, isGoalkeeper),
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const label = new THREE.Sprite(labelMaterial);
  label.scale.set(0.6 * overlayScale, 0.6 * overlayScale, 1);
  label.position.y = PHYSICAL_PLAYER_HEIGHT_M + 0.38;
  label.renderOrder = 8;
  group.add(label);
}

function createPrimitivePlayerToken(actor: TacticActor, scale: number, accent: string): THREE.Group {
  const group = new THREE.Group();
  group.userData.actorId = actor.id;
  group.userData.kind = actor.kind;
  group.userData.isGoalkeeper = actor.isGoalkeeper === true;
  const isGoalkeeper = actor.isGoalkeeper === true;
  const teamColor = tacticTeamColor(actor.team);
  const shirtMaterial = new THREE.MeshStandardMaterial({
    color: isGoalkeeper ? GOALKEEPER_KIT.shirt : teamColor,
    roughness: 0.46,
    metalness: 0.02,
  });
  const shortsMaterial = new THREE.MeshStandardMaterial({
    color: isGoalkeeper ? GOALKEEPER_KIT.shorts : '#13251D',
    roughness: 0.7,
  });
  const socksMaterial = new THREE.MeshStandardMaterial({
    color: isGoalkeeper ? GOALKEEPER_KIT.socks : teamColor,
    roughness: 0.64,
  });
  const glovesMaterial = new THREE.MeshStandardMaterial({ color: GOALKEEPER_KIT.gloves, roughness: 0.55 });
  const bootsMaterial = new THREE.MeshStandardMaterial({ color: '#0B131B', roughness: 0.4, metalness: 0.08 });
  const trimMaterial = new THREE.MeshStandardMaterial({ color: '#F4F0E4', roughness: 0.58 });
  const skinTones = ['#F0CDB4', '#E5BA99', '#D7A27C', '#C18A62', '#9A6747', '#F5DDC8'];
  const hairColors = ['#1B1613', '#2C1D15', '#3C2A1E', '#5A4431', '#0D0C0B'];
  const seed = Math.abs(actor.number);
  const skinMaterial = new THREE.MeshStandardMaterial({
    color: skinTones[seed % skinTones.length],
    roughness: 0.74,
  });
  const hairMaterial = new THREE.MeshStandardMaterial({
    color: hairColors[(seed * 3 + 1) % hairColors.length],
    roughness: 0.86,
  });

  const addPart = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    rotation?: [number, number, number],
    partScale?: [number, number, number],
  ) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x * scale, y * scale, z * scale);
    if (rotation) mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
    if (partScale) mesh.scale.set(partScale[0], partScale[1], partScale[2]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };

  // 双腿、球袜与球鞋：站立时双脚自然分开。
  for (const side of [-1, 1] as const) {
    addPart(
      new THREE.CapsuleGeometry(scale * 0.12, scale * 0.16, 6, 12),
      shortsMaterial,
      side * 0.145,
      0.87,
      0,
      [0, 0, side * 0.035],
    );
    addPart(new THREE.SphereGeometry(scale * 0.1, 14, 10), skinMaterial, side * 0.15, 0.67, 0.005);
    addPart(
      new THREE.CapsuleGeometry(scale * 0.092, scale * 0.3, 6, 12),
      socksMaterial,
      side * 0.15,
      0.39,
      0,
      [0, 0, side * 0.018],
    );
    addPart(
      new THREE.CylinderGeometry(scale * 0.107, scale * 0.107, scale * 0.045, 14),
      trimMaterial,
      side * 0.15,
      0.615,
      0,
    );
    addPart(
      new THREE.SphereGeometry(scale * 0.11, 16, 10),
      bootsMaterial,
      side * 0.15,
      0.085,
      0.062,
      [0, 0, 0],
      [1.02, 0.55, 1.72],
    );
  }

  // 短裤、躯干与球衣。
  addPart(
    new THREE.SphereGeometry(scale * 0.22, 18, 12),
    shortsMaterial,
    0,
    1.03,
    0,
    [0, 0, 0],
    [1.13, 0.62, 0.84],
  );
  addPart(
    new THREE.CapsuleGeometry(scale * 0.245, scale * 0.32, 8, 16),
    shirtMaterial,
    0,
    1.38,
    0,
    [0, 0, 0],
    [1.04, 1, 0.74],
  );
  addPart(
    new THREE.TorusGeometry(scale * 0.115, scale * 0.024, 8, 18),
    trimMaterial,
    0,
    1.71,
    0,
    [Math.PI / 2, 0, 0],
  );

  // 双臂自然下垂，手掌、前臂与短袖球衣分层。
  for (const side of [-1, 1] as const) {
    addPart(
      new THREE.CapsuleGeometry(scale * 0.085, scale * 0.15, 6, 10),
      shirtMaterial,
      side * 0.335,
      1.5,
      0,
      [0, 0, side * 0.16],
    );
    addPart(
      new THREE.CapsuleGeometry(scale * 0.064, scale * 0.2, 6, 10),
      skinMaterial,
      side * 0.397,
      1.22,
      0.012,
      [0, 0, side * 0.11],
    );
    addPart(
      new THREE.SphereGeometry(scale * (isGoalkeeper ? 0.092 : 0.075), 12, 10),
      isGoalkeeper ? glovesMaterial : skinMaterial,
      side * 0.425,
      1.035,
      0.02,
    );
    addPart(
      new THREE.CylinderGeometry(scale * 0.088, scale * 0.088, scale * 0.035, 12),
      trimMaterial,
      side * 0.335,
      1.365,
      0,
      [0, 0, side * 0.16],
    );
  }

  // 脖子、头部、耳朵、鼻子与头发轮廓。
  addPart(new THREE.CylinderGeometry(scale * 0.085, scale * 0.098, scale * 0.14, 14), skinMaterial, 0, 1.76, 0);
  addPart(
    new THREE.SphereGeometry(scale * 0.225, 24, 18),
    skinMaterial,
    0,
    1.97,
    0,
    [0, 0, 0],
    [0.92, 1.08, 0.96],
  );
  for (const side of [-1, 1] as const) {
    addPart(new THREE.SphereGeometry(scale * 0.045, 10, 8), skinMaterial, side * 0.205, 1.97, 0);
  }
  addPart(new THREE.SphereGeometry(scale * 0.038, 10, 8), skinMaterial, 0, 1.955, 0.213);
  addPart(
    new THREE.SphereGeometry(scale * 0.236, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.52),
    hairMaterial,
    0,
    1.985,
    -0.006,
    [0, 0, 0],
    [0.94, 1, 0.98],
  );

  addPlayerOverlay(group, actor, scale, accent);
  return group;
}

function createPlayerToken(
  actor: TacticActor,
  scale: number,
  accent: string,
  template: PlayerTemplate | null,
): THREE.Group {
  if (!template) {
    const fallback = createPrimitivePlayerToken(actor, scale, accent);
    fallback.userData.tokenScale = scale;
    return fallback;
  }
  const group = new THREE.Group();
  group.userData.actorId = actor.id;
  group.userData.kind = actor.kind;
  group.userData.isGoalkeeper = actor.isGoalkeeper === true;
  group.userData.tokenScale = scale;
  const model = createPlayerModel(actor, scale, template);
  group.add(model.root);
  group.userData.animator = model.animator;
  group.userData.modelRoot = model.root;
  addPlayerOverlay(group, actor, scale, accent);
  return group;
}

function createBallShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const gradient = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(0,0,0,0.95)');
    gradient.addColorStop(0.45, 'rgba(0,0,0,0.55)');
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

function createBallToken(actor: TacticActor, radius: number, scale: number, accent: string): THREE.Group {
  const group = new THREE.Group();
  group.userData.actorId = actor.id;
  group.userData.kind = actor.kind;
  group.userData.ballRadius = radius;

  // 地面柔和投影（每帧抵消球抬升高度使其贴地），帮助辨认球在空中的高度，不添加 HUD。
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(radius * 1.6, 32),
    new THREE.MeshBasicMaterial({
      map: createBallShadowTexture(),
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
      color: '#000000',
    }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.renderOrder = 2;
  shadow.raycast = () => {};
  group.add(shadow);
  group.userData.ballShadow = shadow;

  const dropGeometry = new THREE.BufferGeometry();
  dropGeometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0], 3));
  const dropLine = new THREE.Line(
    dropGeometry,
    new THREE.LineBasicMaterial({ color: '#E6F5EC', transparent: true, opacity: 0.34, depthWrite: false }),
  );
  dropLine.visible = false;
  dropLine.renderOrder = 4;
  dropLine.raycast = () => {};
  group.add(dropLine);
  group.userData.ballDropLine = dropLine;

  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 32, 22),
    new THREE.MeshStandardMaterial({
      map: drawFootballTexture(),
      roughness: 0.62,
      metalness: 0.02,
    }),
  );
  ball.name = 'football-body';
  ball.position.y = radius;
  ball.castShadow = true;
  ball.receiveShadow = true;
  group.add(ball);
  group.userData.ballMesh = ball;

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(radius * 1.35, radius * 1.68, 40),
    new THREE.MeshBasicMaterial({
      color: accent,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.068 - BALL_GROUND_Y;
  ring.visible = false;
  ring.renderOrder = 3;
  group.add(ring);
  group.userData.selectionRing = ring;
  const hitRadius = Math.max(radius * 1.8, scale * 0.5);
  const hitProxy = new THREE.Mesh(
    new THREE.CylinderGeometry(hitRadius, hitRadius, radius * 3.2, 12),
    new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    }),
  );
  hitProxy.position.y = radius * 1.4;
  hitProxy.userData.hitProxy = true;
  group.add(hitProxy);
  return group;
}

function syncActorPositions(
  actors: TacticActor[],
  groups: Map<string, THREE.Group>,
  time: number,
  draggingId: string | null,
) {
  for (const actor of actors) {
    if (actor.id === draggingId) continue;
    const group = groups.get(actor.id);
    if (!group) continue;
    const point = actorPointAt(actor, time);
    if (!point) continue;
    if (actor.kind === 'player') {
      group.position.set(point.x, PLAYER_Y, point.y);
      group.rotation.y = actorHeadingAt(actor, time, group.rotation.y);
    }
    // 足球位置与四元数由 updateBallRolling 统一按时间同步，避免重置朝向。
  }
}

function syncPathLines(
  group: THREE.Group,
  actors: TacticActor[],
  selectedId: string | null,
  mode: TacticScenario['mode'],
): WaypointHandle[] {
  disposeTree(group);
  const pitch = TACTIC_PITCHES[mode];
  const scale = pitch.tokenScale;
  const accent = mode === 'futsal' ? '#2FB8A6' : '#F2C230';
  const handles: WaypointHandle[] = [];
  for (const actor of actors) {
    const color = tacticTeamColor(actor.team);
    const selected = actor.id === selectedId;
    if (!selected && actor.waypoints.length < 2) continue;

    if (actor.waypoints.length >= 2) {
      const points = actor.waypoints.map((waypoint) => new THREE.Vector3(waypoint.x, 0.12, waypoint.y));
      const geometry = new THREE.BufferGeometry().setFromPoints(points);
      const material = selected
        ? new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 })
        : new THREE.LineDashedMaterial({
            color,
            transparent: true,
            opacity: actor.team === 'ball' ? 0.55 : 0.42,
            dashSize: scale * 0.55,
            gapSize: scale * 0.42,
          });
      const line = new THREE.Line(geometry, material);
      if (material instanceof THREE.LineDashedMaterial) line.computeLineDistances();
      line.renderOrder = 2;
      group.add(line);

      // 飞行段绘制与实际球心高度轨迹一致的三维弧线；被抬高的关键帧加地面到高度的参考线（圆点仍在地面便于拖拽）。
      if (actor.kind === 'ball') {
        for (let segIndex = 0; segIndex < actor.waypoints.length - 1; segIndex += 1) {
          const from = actor.waypoints[segIndex];
          if (!from.flight) continue;
          const arcPoints = ballFlightArcPreviewPoints(actor, segIndex, pitch.ballVisualRadius, 32);
          if (arcPoints.length < 2) continue;
          const arcGeo = new THREE.BufferGeometry().setFromPoints(arcPoints);
          const arcLine = new THREE.Line(
            arcGeo,
            new THREE.LineBasicMaterial({
              color: accent,
              transparent: true,
              opacity: selected ? 0.96 : 0.62,
              depthWrite: false,
            }),
          );
          arcLine.renderOrder = 3;
          arcLine.raycast = () => {};
          group.add(arcLine);
        }
        for (const waypoint of actor.waypoints) {
          const h = waypointHeight(waypoint);
          if (h <= 0.02) continue;
          const stemGeo = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(waypoint.x, 0.14, waypoint.y),
            new THREE.Vector3(waypoint.x, 0.14 + h, waypoint.y),
          ]);
          const stem = new THREE.Line(
            stemGeo,
            new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: selected ? 0.85 : 0.45 }),
          );
          stem.raycast = () => {};
          group.add(stem);
        }
      }
    }

    if (selected) {
      const coreGeometry = new THREE.SphereGeometry(scale * 0.21, 18, 12);
      const coreMaterial = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
        depthWrite: false,
      });
      const haloGeometry = new THREE.TorusGeometry(scale * 0.31, scale * 0.045, 8, 32);
      const haloMaterial = new THREE.MeshBasicMaterial({
        color: actor.team === 'ball' ? accent : '#F4F7F2',
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        depthWrite: false,
      });
      const hitGeometry = new THREE.CylinderGeometry(scale * 0.85, scale * 0.85, scale * 0.24, 20);
      const hitMaterial = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
        colorWrite: false,
      });
      for (const waypoint of actor.waypoints) {
        const handleGroup = new THREE.Group();
        handleGroup.position.set(waypoint.x, 0.16, waypoint.y);
        handleGroup.userData.waypointHandle = true;
        handleGroup.userData.actorId = actor.id;
        handleGroup.userData.waypointTime = waypoint.t;

        const core = new THREE.Mesh(coreGeometry, coreMaterial);
        core.renderOrder = 6;
        handleGroup.add(core);

        const halo = new THREE.Mesh(haloGeometry, haloMaterial);
        halo.rotation.x = -Math.PI / 2;
        halo.renderOrder = 5;
        handleGroup.add(halo);

        const hitProxy = new THREE.Mesh(hitGeometry, hitMaterial);
        hitProxy.userData.waypointHandle = true;
        handleGroup.add(hitProxy);

        group.add(handleGroup);
        handles.push({ actorId: actor.id, time: waypoint.t, group: handleGroup });
      }
    } else {
      const markerGeometry = new THREE.SphereGeometry(scale * 0.12, 12, 8);
      const markerMaterial = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.62 });
      for (const waypoint of actor.waypoints) {
        const marker = new THREE.Mesh(markerGeometry, markerMaterial);
        marker.position.set(waypoint.x, 0.15, waypoint.y);
        marker.renderOrder = 3;
        group.add(marker);
      }
    }
  }
  return handles;
}

function framePitch(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  mode: TacticScenario['mode'],
  width: number,
  height: number,
) {
  const pitch = TACTIC_PITCHES[mode];
  const aspect = Math.max(0.35, width / Math.max(1, height));
  const portrait = aspect < 0.9;
  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
  const visibleWidth = portrait ? pitch.width : pitch.length;
  const visibleDepth = portrait ? pitch.length : pitch.width;
  const distance = Math.max(
    (visibleWidth * 0.62) / Math.max(0.05, Math.tan(hFov / 2)),
    (visibleDepth * 0.6) / Math.max(0.05, Math.tan(vFov / 2)),
    pitch.length * 0.8,
  );
  const elevation = THREE.MathUtils.degToRad(55);
  const horizontal = Math.cos(elevation) * distance;
  const vertical = Math.sin(elevation) * distance;
  if (portrait) camera.position.set(horizontal, vertical, 0);
  else camera.position.set(0, vertical, horizontal);
  controls.target.set(0, 0, 0);
  controls.minDistance = Math.max(5, pitch.length * 0.08);
  controls.maxDistance = Math.max(160, pitch.length * 2.4);
  controls.update();
}

export default function TacticsCanvas({
  scenario,
  currentTime,
  selectedId,
  tool,
  onSelectActor,
  onMoveActor,
  onMoveWaypoint,
  onAddAt,
  focusRequest,
  onContactReportsChange,
}: TacticsCanvasProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const fieldGroupRef = useRef<THREE.Group | null>(null);
  const actorsGroupRef = useRef<THREE.Group | null>(null);
  const pathsGroupRef = useRef<THREE.Group | null>(null);
  const actorObjectsRef = useRef<Map<string, THREE.Group>>(new Map());
  const waypointHandlesRef = useRef<WaypointHandle[]>([]);
  const playerTemplateRef = useRef<PlayerTemplate | null>(null);
  const resetCameraRef = useRef<(() => void) | null>(null);
  const focusRegionRef = useRef<((req: TacticsFocusRequest) => void) | null>(null);
  const contactEvaluatorRef = useRef<ReturnType<typeof createContactEvaluator> | null>(null);
  const contactReportsKeyRef = useRef('');
  const onContactReportsChangeRef = useRef(onContactReportsChange);
  onContactReportsChangeRef.current = onContactReportsChange;
  const draggingRef = useRef<DragState | null>(null);
  const dragPointRef = useRef<TacticPoint | null>(null);
  const handlersRef = useRef<CanvasHandlers>({ onSelectActor, onMoveActor, onMoveWaypoint, onAddAt });
  const stateRef = useRef({ scenario, currentTime, selectedId, tool });
  const [ready, setReady] = useState(false);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [playerTemplateStatus, setPlayerTemplateStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  handlersRef.current = { onSelectActor, onMoveActor, onMoveWaypoint, onAddAt };
  stateRef.current = { scenario, currentTime, selectedId, tool };

  const actorSignature = useMemo(
    () =>
      `${scenario.mode}|${scenario.actors
        .map((actor) => `${actor.id}:${actor.kind}:${actor.team}:${actor.number}:${actor.isGoalkeeper ? 1 : 0}`)
        .join('|')}`,
    [scenario.mode, scenario.actors],
  );

  useEffect(() => {
    let cancelled = false;
    loadPlayerTemplate()
      .then((template) => {
        if (cancelled) {
          disposePlayerTemplate(template);
          return;
        }
        const previous = playerTemplateRef.current;
        playerTemplateRef.current = template;
        if (previous) disposePlayerTemplate(previous);
        setPlayerTemplateStatus('ready');
      })
      .catch((error) => {
        if (!cancelled) {
          setPlayerTemplateStatus('failed');
          console.warn('球员模型加载失败，继续使用简化人形。', error);
        }
      });
    return () => {
      cancelled = true;
      const template = playerTemplateRef.current;
      playerTemplateRef.current = null;
      if (template) disposePlayerTemplate(template);
    };
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setSceneError('当前浏览器无法启动 WebGL 3D 画面，请更换浏览器或开启硬件加速后再试。');
      return;
    }
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 1200);
    const isCompact = window.innerWidth < 768;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isCompact ? 1.5 : 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;
    renderer.shadowMap.enabled = !isCompact;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    host.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = true;
    controls.screenSpacePanning = false;
    controls.minPolarAngle = 0.12;
    controls.maxPolarAngle = Math.PI / 2 - 0.045;
    controls.zoomSpeed = 0.85;
    controls.rotateSpeed = 0.62;
    controls.panSpeed = 0.75;
    controls.target.set(0, 0, 0);

    const hemisphere = new THREE.HemisphereLight('#FFFFFF', '#0A251B', 1.7);
    scene.add(hemisphere);
    const keyLight = new THREE.DirectionalLight('#FFF6DF', 2.6);
    keyLight.position.set(-42, 82, 42);
    keyLight.castShadow = renderer.shadowMap.enabled;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 260;
    keyLight.shadow.camera.left = -75;
    keyLight.shadow.camera.right = 75;
    keyLight.shadow.camera.top = 62;
    keyLight.shadow.camera.bottom = -62;
    keyLight.shadow.bias = -0.0004;
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight('#8FC3FF', 0.75);
    fillLight.position.set(58, 34, -55);
    scene.add(fillLight);

    const fieldGroup = new THREE.Group();
    const actorsGroup = new THREE.Group();
    const pathsGroup = new THREE.Group();
    scene.add(fieldGroup, actorsGroup, pathsGroup);
    fieldGroupRef.current = fieldGroup;
    actorsGroupRef.current = actorsGroup;
    pathsGroupRef.current = pathsGroup;
    sceneRef.current = scene;
    cameraRef.current = camera;
    rendererRef.current = renderer;
    controlsRef.current = controls;

    const resize = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    resize();
    framePitch(camera, controls, stateRef.current.scenario.mode, host.clientWidth, host.clientHeight);
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);
    resetCameraRef.current = () => {
      framePitch(camera, controls, stateRef.current.scenario.mode, host.clientWidth, host.clientHeight);
    };
    focusRegionRef.current = (req) => {
      const width = Math.max(1, host.clientWidth);
      const height = Math.max(1, host.clientHeight);
      const aspect = Math.max(0.3, width / height);
      const vFov = THREE.MathUtils.degToRad(camera.fov);
      const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
      const fitTan = Math.max(0.05, Math.tan(Math.min(vFov, hFov) / 2));
      const radius = Math.max(2.8, req.radius);
      const distance = Math.max(6.5, (radius * 0.95) / fitTan);
      const elevation = THREE.MathUtils.degToRad(35);
      const azimuth = THREE.MathUtils.degToRad(30);
      const target = new THREE.Vector3(req.x, Math.min(1.4, Math.max(0.7, radius * 0.18)), req.z);
      camera.position.set(
        target.x + Math.sin(azimuth) * Math.cos(elevation) * distance,
        target.y + Math.sin(elevation) * distance,
        target.z + Math.cos(azimuth) * Math.cos(elevation) * distance,
      );
      controls.target.copy(target);
      controls.minDistance = 2.2;
      controls.maxDistance = Math.max(120, TACTIC_PITCHES[stateRef.current.scenario.mode].length * 2.4);
      controls.update();
      camera.updateMatrixWorld(true);
    };

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const planeHit = new THREE.Vector3();
    const updatePointer = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
    };
    const pickActorHit = (): { actorId: string; distance: number } | null => {
      const groups = Array.from(actorObjectsRef.current.values());
      if (groups.length === 0) return null;
      const hits = raycaster.intersectObjects(groups, true);
      for (const hit of hits) {
        let object: THREE.Object3D | null = hit.object;
        while (object) {
          if (typeof object.userData.actorId === 'string') {
            return { actorId: object.userData.actorId, distance: hit.distance };
          }
          object = object.parent;
        }
      }
      return null;
    };
    const pickActor = (): string | null => pickActorHit()?.actorId ?? null;
    const pickWaypointHit = (): { handle: WaypointHandle; distance: number } | null => {
      const handles = waypointHandlesRef.current;
      if (handles.length === 0) return null;
      const hits = raycaster.intersectObjects(
        handles.map((handle) => handle.group),
        true,
      );
      for (const hit of hits) {
        let object: THREE.Object3D | null = hit.object;
        while (object) {
          if (object.userData.waypointHandle === true) {
            const actorId = object.userData.actorId;
            const time = object.userData.waypointTime;
            if (typeof actorId === 'string' && typeof time === 'number') {
              const handle =
                handles.find(
                  (item) => item.actorId === actorId && Math.abs(item.time - time) <= 0.001,
                ) ?? null;
              return handle ? { handle, distance: hit.distance } : null;
            }
          }
          object = object.parent;
        }
      }
      return null;
    };
    const pickWaypoint = (): WaypointHandle | null => pickWaypointHit()?.handle ?? null;
    const pickPoint = (): TacticPoint | null => {
      if (!raycaster.ray.intersectPlane(groundPlane, planeHit)) return null;
      const mode = stateRef.current.scenario.mode;
      const pitch = TACTIC_PITCHES[mode];
      if (Math.abs(planeHit.x) > pitch.length / 2 + 2 || Math.abs(planeHit.z) > pitch.width / 2 + 2) return null;
      return clampTacticPoint({ x: planeHit.x, y: planeHit.z }, mode);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      updatePointer(event);
      const currentTool = stateRef.current.tool;
      if (currentTool !== 'select') {
        const point = pickPoint();
        if (point) {
          event.preventDefault();
          event.stopPropagation();
          handlersRef.current.onAddAt(currentTool, point);
        }
        return;
      }
      const waypointHit = pickWaypointHit();
      const actorHit = pickActorHit();
      if (waypointHit && (!actorHit || waypointHit.distance < actorHit.distance)) {
        const waypoint = waypointHit.handle;
        const groundPoint = pickPoint();
        if (!groundPoint) return;
        event.preventDefault();
        event.stopPropagation();
        controls.enabled = false;
        try {
          renderer.domElement.setPointerCapture(event.pointerId);
        } catch {
          /* 某些触屏浏览器不支持 pointer capture，窗口事件仍能继续拖拽 */
        }
        draggingRef.current = {
          kind: 'waypoint',
          actorId: waypoint.actorId,
          time: waypoint.time,
          pointerId: event.pointerId,
          offsetX: waypoint.group.position.x - groundPoint.x,
          offsetZ: waypoint.group.position.z - groundPoint.y,
        };
        dragPointRef.current = { x: waypoint.group.position.x, y: waypoint.group.position.z };
        renderer.domElement.style.cursor = 'grabbing';
        handlersRef.current.onSelectActor(waypoint.actorId);
        return;
      }
      if (!actorHit) {
        handlersRef.current.onSelectActor(null);
        return;
      }
      const actorId = actorHit.actorId;
      const group = actorObjectsRef.current.get(actorId);
      if (!group || !pickPoint()) return;
      event.preventDefault();
      event.stopPropagation();
      controls.enabled = false;
      try {
        renderer.domElement.setPointerCapture(event.pointerId);
      } catch {
        /* 某些触屏浏览器不支持 pointer capture，窗口事件仍能继续拖拽 */
      }
      const groundPoint = pickPoint();
      if (!groundPoint) {
        controls.enabled = true;
        return;
      }
      draggingRef.current = {
        kind: 'actor',
        actorId,
        pointerId: event.pointerId,
        offsetX: group.position.x - groundPoint.x,
        offsetZ: group.position.z - groundPoint.y,
      };
      dragPointRef.current = { x: group.position.x, y: group.position.z };
      renderer.domElement.style.cursor = 'grabbing';
      handlersRef.current.onSelectActor(actorId);
    };

    const onPointerMove = (event: PointerEvent) => {
      updatePointer(event);
      const drag = draggingRef.current;
      if (drag) {
        event.preventDefault();
        event.stopPropagation();
        if (!raycaster.ray.intersectPlane(groundPlane, planeHit)) return;
        const mode = stateRef.current.scenario.mode;
        const next = clampTacticPoint(
          { x: planeHit.x + drag.offsetX, y: planeHit.z + drag.offsetZ },
          mode,
        );
        dragPointRef.current = next;
        if (drag.kind === 'waypoint') {
          const handle = waypointHandlesRef.current.find(
            (item) => item.actorId === drag.actorId && Math.abs(item.time - drag.time) <= 0.001,
          );
          if (handle) handle.group.position.set(next.x, 0.16, next.y);
        } else {
          const group = actorObjectsRef.current.get(drag.actorId);
          if (group) {
            const draggedKind = stateRef.current.scenario.actors.find((item) => item.id === drag.actorId)?.kind;
            group.position.set(next.x, draggedKind === 'ball' ? BALL_GROUND_Y : PLAYER_Y, next.y);
          }
        }
        return;
      }
      if (event.pointerType !== 'mouse') return;
      renderer.domElement.style.cursor =
        stateRef.current.tool === 'select'
          ? pickWaypoint() || pickActor()
            ? 'grab'
            : 'default'
          : 'crosshair';
    };

    const endDrag = (event: PointerEvent) => {
      const drag = draggingRef.current;
      if (!drag) return;
      event.preventDefault();
      event.stopPropagation();
      draggingRef.current = null;
      controls.enabled = true;
      try {
        renderer.domElement.releasePointerCapture(drag.pointerId);
      } catch {
        /* 忽略未捕获的 pointerId */
      }
      const point = dragPointRef.current;
      dragPointRef.current = null;
      if (point) {
        if (drag.kind === 'waypoint') {
          handlersRef.current.onMoveWaypoint(drag.actorId, drag.time, point);
        } else {
          handlersRef.current.onMoveActor(drag.actorId, point);
        }
      }
      renderer.domElement.style.cursor = stateRef.current.tool === 'select' ? 'grab' : 'crosshair';
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown, true);
    renderer.domElement.addEventListener('pointermove', onPointerMove, true);
    renderer.domElement.addEventListener('pointerup', endDrag, true);
    renderer.domElement.addEventListener('pointercancel', endDrag, true);
    window.addEventListener('pointerup', endDrag, true);
    window.addEventListener('pointercancel', endDrag, true);

    let frameId = 0;
    let inView = true;
    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver((entries) => {
            inView = entries[0]?.isIntersecting ?? true;
          })
        : null;
    intersectionObserver?.observe(host);
    const render = () => {
      frameId = requestAnimationFrame(render);
      if (!inView) return;
      controls.update();
      updatePlayerAnimations(
        stateRef.current.scenario.actors,
        actorObjectsRef.current,
        stateRef.current.currentTime,
        stateRef.current.scenario.actionCues,
      );
      updateBallRolling(
        stateRef.current.scenario.actors,
        actorObjectsRef.current,
        stateRef.current.currentTime,
        TACTIC_PITCHES[stateRef.current.scenario.mode].ballVisualRadius,
        draggingRef.current?.kind === 'actor' ? draggingRef.current.actorId : null,
      );
      renderer.render(scene, camera);
    };
    render();
    setReady(true);

    const debugWindow = window as unknown as {
      __tacticsDebug?: {
        snapshot: () => unknown;
        focusCamera: (position: [number, number, number], target: [number, number, number]) => void;
        resetCamera: () => void;
        setLabelsVisible: (visible: boolean) => void;
        renderNow: () => void;
        measureCueContact?: (cueId: string, time?: number) => unknown;
        measureAllCueContacts?: () => unknown;
        cameraView?: () => unknown;
        actorScreenMetrics?: (id: string) => unknown;
        setPathHelpersVisible?: (visible: boolean) => void;
        projectActor: (id: string) => { x: number; y: number } | null;
        projectPoint: (x: number, z: number) => { x: number; y: number } | null;
      };
    };
    if (import.meta.env.DEV) {
      debugWindow.__tacticsDebug = {
        snapshot: () => {
          const goals: unknown[] = [];
          fieldGroup.traverse((object) => {
            if (object.name !== 'goal') return;
            const group = object as THREE.Group;
            const front = group.getObjectByName('goal-front-frame') as THREE.Mesh | undefined;
            const net = group.getObjectByName('goal-net') as THREE.Mesh | undefined;
            front?.geometry.computeBoundingBox();
            net?.geometry.computeBoundingBox();
            const spec = group.userData.goalSpec as { netBottomDepth: number };
            const backLocal = group.localToWorld(new THREE.Vector3(spec.netBottomDepth, 0, 0));
            goals.push({
              position: group.position.toArray(),
              rotationY: group.rotation.y,
              spec,
              hasFrontFrame: Boolean(front),
              hasRearSupport: Boolean(group.getObjectByName('goal-rear-support')),
              hasStabilizer: Boolean(group.getObjectByName('goal-stabilizer')),
              hasNet: Boolean(net),
              netVertices: net?.geometry.getAttribute('position')?.count ?? 0,
              netHasTexture: Boolean((net?.material as THREE.MeshBasicMaterial | undefined)?.map),
              frontBoxLocal: front?.geometry.boundingBox
                ? { min: front.geometry.boundingBox.min.toArray(), max: front.geometry.boundingBox.max.toArray() }
                : null,
              backNetWorld: backLocal.toArray(),
              drawCallsApprox: group.children.filter((child) => (child as THREE.Mesh).isMesh).length,
            });
          });
          const players = stateRef.current.scenario.actors
            .filter((actor) => actor.kind === 'player')
            .map((actor) => {
              const group = actorObjectsRef.current.get(actor.id);
              const kits: string[] = [];
              const kitColors: Record<string, string> = {};
              const kitGeometryIds: Record<string, string> = {};
              const boneLocal: Record<string, number[]> = {};
              group?.traverse((object) => {
                if (object.name.startsWith('Kit_')) {
                  kits.push(object.name);
                  const mesh = object as THREE.Mesh;
                  const material = mesh.material as THREE.MeshStandardMaterial | undefined;
                  if (material?.color) kitColors[object.name] = `#${material.color.getHexString()}`;
                  if (mesh.geometry) kitGeometryIds[object.name] = mesh.geometry.uuid;
                }
              });
              const modelRoot = group?.userData.modelRoot as THREE.Object3D | undefined;
              if (group && modelRoot) {
                modelRoot.updateMatrixWorld(true);
                for (const name of ['pelvis', 'neck_01', 'Head', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r', 'foot_l', 'foot_r', 'ball_l', 'ball_r', 'hand_l', 'hand_r', 'lowerarm_l', 'lowerarm_r', 'spine_03']) {
                  const bone = modelRoot.getObjectByName(name);
                  if (bone) {
                    const local = group.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
                    boneLocal[name] = local.toArray().map((value) => Number(value.toFixed(3)));
                  }
                }
              }
              return {
                id: actor.id,
                number: actor.number,
                team: actor.team,
                isGoalkeeper: actor.isGoalkeeper === true,
                groupIsGoalkeeper: group?.userData.isGoalkeeper === true,
                kits,
                kitColors,
                kitGeometryIds,
                position: group?.position.toArray() ?? null,
                rotationY: group?.rotation.y ?? null,
                runBlend: group?.userData.runBlend ?? 0,
                motionSpeed: group?.userData.motionSpeed ?? 0,
                activeActionId: group?.userData.activeActionId ?? null,
                activeActionKind: group?.userData.activeActionKind ?? null,
                activeActionWeight: group?.userData.activeActionWeight ?? 0,
                activeActionClipTime: group?.userData.activeActionClipTime ?? 0,
                activeActionPhase: group?.userData.activeActionPhase ?? null,
                activeActionIsToucher: group?.userData.activeActionIsToucher ?? null,
                boneLocal,
              };
            });
          const balls = stateRef.current.scenario.actors
            .filter((actor) => actor.kind === 'ball')
            .map((actor) => {
              const group = actorObjectsRef.current.get(actor.id);
              const mesh = group?.userData.ballMesh as THREE.Mesh | undefined;
              const worldPos = mesh?.getWorldPosition(new THREE.Vector3());
              return {
                id: actor.id,
                position: group?.position.toArray() ?? null,
                quaternion: mesh?.quaternion.toArray() ?? null,
                radius: group?.userData.ballRadius ?? null,
                ballHeight: group?.userData.ballHeight ?? 0,
                airborne: group?.userData.ballAirborne ?? false,
                groupY: group?.position.y ?? null,
                traveledDistance: group?.userData.traveledDistance ?? 0,
                bottomWorldY: worldPos ? worldPos.y - (group?.userData.ballRadius as number) : null,
              };
            });
          return {
            mode: stateRef.current.scenario.mode,
            currentTime: stateRef.current.currentTime,
            pitch: TACTIC_PITCHES[stateRef.current.scenario.mode],
            playerTemplateLoaded: Boolean(playerTemplateRef.current),
            goals,
            players,
            balls,
            rendererInfo: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles },
          };
        },
        focusCamera: (position, target) => {
          camera.position.set(position[0], position[1], position[2]);
          controls.target.set(target[0], target[1], target[2]);
          controls.update();
          camera.updateMatrixWorld(true);
        },
        resetCamera: () => resetCameraRef.current?.(),
        measureCueContact: (cueId, time) => {
          const sc = stateRef.current.scenario;
          const cue = (sc.actionCues ?? []).find((item) => item.id === cueId);
          if (!cue) return null;
          const snapshotTransforms = new Map<string, { p: THREE.Vector3; ry: number }>();
          for (const [id, g] of actorObjectsRef.current) snapshotTransforms.set(id, { p: g.position.clone(), ry: g.rotation.y });
          try {
            const ball = sc.actors.find((a) => a.kind === 'ball');
            const pitch = TACTIC_PITCHES[sc.mode];
            const t = time ?? cue.contactTime;
            return measureCueContactWithGroups(sc.actors, actorObjectsRef.current, ball, cue, pitch.ballVisualRadius, sc.actionCues ?? [], t);
          } finally {
            for (const [id, saved] of snapshotTransforms) {
              const g = actorObjectsRef.current.get(id);
              if (g) { g.position.copy(saved.p); g.rotation.y = saved.ry; }
            }
            updatePlayerAnimations(sc.actors, actorObjectsRef.current, stateRef.current.currentTime, sc.actionCues);
            updateBallRolling(sc.actors, actorObjectsRef.current, stateRef.current.currentTime, TACTIC_PITCHES[sc.mode].ballVisualRadius);
          }
        },
        measureAllCueContacts: () => {
          const sc = stateRef.current.scenario;
          const snapshotTransforms = new Map<string, { p: THREE.Vector3; ry: number }>();
          for (const [id, g] of actorObjectsRef.current) snapshotTransforms.set(id, { p: g.position.clone(), ry: g.rotation.y });
          try {
            const pitch = TACTIC_PITCHES[sc.mode];
            const ball = sc.actors.find((a) => a.kind === 'ball');
            return (sc.actionCues ?? [])
              .map((cue) => measureCueContactWithGroups(sc.actors, actorObjectsRef.current, ball, cue, pitch.ballVisualRadius, sc.actionCues ?? [], cue.contactTime))
              .filter(Boolean);
          } finally {
            for (const [id, saved] of snapshotTransforms) {
              const g = actorObjectsRef.current.get(id);
              if (g) { g.position.copy(saved.p); g.rotation.y = saved.ry; }
            }
            updatePlayerAnimations(sc.actors, actorObjectsRef.current, stateRef.current.currentTime, sc.actionCues);
            updateBallRolling(sc.actors, actorObjectsRef.current, stateRef.current.currentTime, TACTIC_PITCHES[sc.mode].ballVisualRadius);
          }
        },
        cameraView: () => ({
          position: camera.position.toArray(),
          target: controls.target.toArray(),
          fov: camera.fov,
        }),
        actorScreenMetrics: (id) => {
          const group = actorObjectsRef.current.get(id);
          if (!group) return null;
          const rect = renderer.domElement.getBoundingClientRect();
          group.updateMatrixWorld(true);
          const pts: THREE.Vector3[] = [];
          for (const name of ['pelvis', 'Head', 'foot_l', 'foot_r', 'ball_l', 'ball_r', 'hand_l', 'hand_r']) {
            const o = group.getObjectByName(name);
            if (o) {
              const v = o.getWorldPosition(new THREE.Vector3());
              if (name === 'Head') v.y += 0.14;
              pts.push(v.project(camera));
            }
          }
          const xs = pts.map((p) => (p.x + 1) * 0.5 * rect.width);
          const ys = pts.map((p) => (1 - p.y) * 0.5 * rect.height);
          const minX = Math.min(...xs), maxX = Math.max(...xs);
          const minY = Math.min(...ys), maxY = Math.max(...ys);
          const widthPx = maxX - minX;
          const heightPx = maxY - minY;
          return {
            topPx: minY,
            bottomPx: maxY,
            widthPx,
            heightPx,
            maxSpanPx: Math.max(widthPx, heightPx),
            centerScreenX: (minX + maxX) * 0.5,
            centerScreenY: (minY + maxY) * 0.5,
          };
        },
        setPathHelpersVisible: (visible) => {
          if (pathsGroupRef.current) pathsGroupRef.current.visible = visible;
        },
        setLabelsVisible: (visible) => {
          for (const group of actorObjectsRef.current.values()) {
            group.traverse((object) => {
              if ((object as THREE.Sprite).isSprite) object.visible = visible;
            });
          }
        },
        renderNow: () => {
          controls.update();
          camera.updateMatrixWorld(true);
          renderer.render(scene, camera);
        },
        projectPoint: (x, z) => {
          const rect = renderer.domElement.getBoundingClientRect();
          const point = new THREE.Vector3(x, 0.1, z).project(camera);
          return { x: rect.left + (point.x + 1) * 0.5 * rect.width, y: rect.top + (1 - point.y) * 0.5 * rect.height };
        },
        projectActor: (id) => {
          const group = actorObjectsRef.current.get(id);
          if (!group) return null;
          const rect = renderer.domElement.getBoundingClientRect();
          const point = group.position.clone();
          point.y += PHYSICAL_PLAYER_HEIGHT_M * 0.56;
          point.project(camera);
          return { x: rect.left + (point.x + 1) * 0.5 * rect.width, y: rect.top + (1 - point.y) * 0.5 * rect.height };
        },
      };
    }

    return () => {
      if (import.meta.env.DEV && debugWindow.__tacticsDebug) delete debugWindow.__tacticsDebug;
      cancelAnimationFrame(frameId);
      intersectionObserver?.disconnect();
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown, true);
      renderer.domElement.removeEventListener('pointermove', onPointerMove, true);
      renderer.domElement.removeEventListener('pointerup', endDrag, true);
      renderer.domElement.removeEventListener('pointercancel', endDrag, true);
      window.removeEventListener('pointerup', endDrag, true);
      window.removeEventListener('pointercancel', endDrag, true);
      controls.dispose();
      waypointHandlesRef.current = [];
      disposeTree(scene);
      renderer.dispose();
      if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement);
      sceneRef.current = null;
      cameraRef.current = null;
      rendererRef.current = null;
      controlsRef.current = null;
      fieldGroupRef.current = null;
      actorsGroupRef.current = null;
      pathsGroupRef.current = null;
      actorObjectsRef.current.clear();
      resetCameraRef.current = null;
      focusRegionRef.current = null;
      contactEvaluatorRef.current?.dispose();
      contactEvaluatorRef.current = null;
      setReady(false);
    };
  }, []);

  useEffect(() => {
    const fieldGroup = fieldGroupRef.current;
    if (!ready || !fieldGroup) return;
    disposeTree(fieldGroup);
    fieldGroup.add(buildPitch(scenario.mode));
    const host = hostRef.current;
    if (host) resetCameraRef.current?.();
  }, [ready, scenario.mode]);

  useEffect(() => {
    const actorsGroup = actorsGroupRef.current;
    if (!ready || !actorsGroup) return;
    disposeTree(actorsGroup);
    actorObjectsRef.current.clear();
    const accent = scenario.mode === 'futsal' ? '#2FB8A6' : '#F2C230';
    const scale = TACTIC_PITCHES[scenario.mode].tokenScale;
    for (const actor of scenario.actors) {
      let group: THREE.Group;
      if (actor.kind === 'ball') {
        group = createBallToken(actor, TACTIC_PITCHES[scenario.mode].ballVisualRadius, scale, accent);
      } else if (playerTemplateRef.current) {
        group = createPlayerToken(actor, scale, accent, playerTemplateRef.current);
      } else if (playerTemplateStatus === 'failed') {
        group = createPlayerToken(actor, scale, accent, null);
      } else {
        continue;
      }
      actorsGroup.add(group);
      actorObjectsRef.current.set(actor.id, group);
    }
    syncActorPositions(
      scenario.actors,
      actorObjectsRef.current,
      currentTime,
      draggingRef.current?.kind === 'actor' ? draggingRef.current.actorId : null,
    );
    for (const [id, group] of actorObjectsRef.current) {
      const ring = group.userData.selectionRing as THREE.Object3D | undefined;
      if (ring) ring.visible = id === selectedId;
    }
  }, [ready, actorSignature, scenario.mode, playerTemplateStatus]);

  useEffect(() => {
    if (!ready) return;
    syncActorPositions(
      scenario.actors,
      actorObjectsRef.current,
      currentTime,
      draggingRef.current?.kind === 'actor' ? draggingRef.current.actorId : null,
    );
    updateBallRolling(
      scenario.actors,
      actorObjectsRef.current,
      currentTime,
      TACTIC_PITCHES[scenario.mode].ballVisualRadius,
    );
    updatePlayerAnimations(
      scenario.actors,
      actorObjectsRef.current,
      currentTime,
      scenario.actionCues,
    );
  }, [ready, scenario.actors, scenario.actionCues, scenario.mode, currentTime]);

  useEffect(() => {
    if (!ready) return;
    for (const [id, group] of actorObjectsRef.current) {
      const ring = group.userData.selectionRing as THREE.Object3D | undefined;
      if (ring) ring.visible = id === selectedId;
    }
  }, [ready, selectedId]);

  useEffect(() => {
    const pathsGroup = pathsGroupRef.current;
    if (!ready || !pathsGroup) return;
    waypointHandlesRef.current = syncPathLines(
      pathsGroup,
      scenario.actors,
      selectedId,
      scenario.mode,
    );
  }, [ready, scenario.actors, selectedId, scenario.mode]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.style.cursor = tool === 'select' ? 'default' : 'crosshair';
  }, [tool]);

  useEffect(() => {
    if (!ready || !focusRequest) return;
    focusRegionRef.current?.(focusRequest);
  }, [ready, focusRequest]);

  useEffect(() => {
    if (!ready || playerTemplateStatus !== 'ready' || !playerTemplateRef.current) return;
    if (!contactEvaluatorRef.current) contactEvaluatorRef.current = createContactEvaluator(playerTemplateRef.current);
    const reports = contactEvaluatorRef.current.evaluate(scenario);
    const key = JSON.stringify(
      reports.map((r) => [r.cueId, r.ok, r.surfaceGapM, r.warnings, r.ballBeyondGlovesM, r.ballHeadClearanceM, r.ballBottomHeightM]),
    );
    if (key !== contactReportsKeyRef.current) {
      contactReportsKeyRef.current = key;
      onContactReportsChangeRef.current?.(reports);
    }
  }, [ready, playerTemplateStatus, scenario]);

  return (
    <div className="relative h-full w-full overflow-hidden rounded-[18px]" style={{ background: 'radial-gradient(circle at 50% 22%, var(--theme-primary) 0%, var(--theme-primary-deep) 74%)' }}>
      <div ref={hostRef} className="h-full w-full" role="img" aria-label="可交互的 3D 足球战术沙盘：拖拽球员调整站位，拖动轨迹圆点修改路径，旋转或缩放球场查看空间关系" />
      {!ready && !sceneError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#06150f]/50 text-sm font-medium text-cream/80">
          正在加载 3D 球场…
        </div>
      )}
      {sceneError && (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm leading-relaxed text-cream/85">
          {sceneError}
        </div>
      )}
      {ready && !sceneError && (
        <>
          {playerTemplateStatus === 'loading' && (
            <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-cream/15 bg-black/35 px-3 py-1.5 text-[11.5px] text-cream/75 backdrop-blur">
              正在加载球员模型…
            </div>
          )}
          <button
            type="button"
            onClick={() => resetCameraRef.current?.()}
            className="absolute right-3 top-3 inline-flex h-9 items-center gap-1.5 rounded-full border border-cream/20 bg-black/25 px-3 text-[12px] font-medium text-cream/85 backdrop-blur transition-colors hover:border-cream/45 hover:bg-black/45 hover:text-cream"
            aria-label="重置球场视角"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 12a9 9 0 1 0 3-6.7" />
              <path d="M3 4v5h5" />
            </svg>
            重置视角
          </button>
          <div className="pointer-events-none absolute bottom-3 left-3 hidden rounded-full border border-cream/15 bg-black/25 px-3 py-1.5 text-[11.5px] text-cream/70 backdrop-blur sm:block">
            拖动旋转 · 双指/滚轮缩放 · 点击球员拖动站位
          </div>
        </>
      )}
    </div>
  );
}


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
import { PHYSICAL_PLAYER_HEIGHT_M } from '@/lib/player-motion';
import { createContactEvaluator, measureCueContactWithGroups, type CueContactReport } from '@/lib/action-contact';
import {
  DIVE_CONTACT_HEIGHT_M,
  actorBodyFacingAt,
  actorPointAt,
  clampTacticPoint,
  defaultFlightArcHeight,
  normalizeTacticScenario,
  resolveDiveDirection,
  TACTIC_PITCHES,
  tacticTeamColor,
  waypointHeight,
  type TacticActionCue,
  type TacticActor,
  type TacticDiveHeightLevel,
  type TacticPoint,
  type TacticScenario,
} from '@/lib/tactics';
import type { ReplayVideoDimensions } from '@/lib/replay-export';

export type TacticsTool = 'select' | 'add-attack' | 'add-defense' | 'add-goalkeeper' | 'add-ball';

export interface TacticsOfflineReplaySession {
  /** 按固定场景时间 t（秒）渲染一帧干净回放画面到共享 2D canvas（含球员号码牌，不含任何编辑手柄）。 */
  renderAtTime: (timeSeconds: number) => HTMLCanvasElement;
  /** 恢复编辑辅助物可见性、主相机控制与主场景时间同步，释放离屏 GPU 缓冲（幂等）。 */
  dispose: () => void;
}

export interface TacticsOfflineReplayController {
  startOfflineReplayRender: (options: ReplayVideoDimensions) => TacticsOfflineReplaySession;
}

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
  /** 当前在面板中选中的动作片段（决定扑救方向手柄显示哪一条）。 */
  selectedCueId?: string | null;
  onSetActorFacing?: (actorId: string, facingRad: number) => void;
  onSetDiveTarget?: (cueId: string, target: { dx: number; dz: number }) => void;
  onPreviewTime?: (time: number) => void;
  selectedBallSegmentIndex?: number;
  onSetFlightArcHeight?: (segmentIndex: number, arcHeight: number) => void;
  /** 外部持有以调用离线逐帧视频导出（不触发 React 重渲染或修改场景状态）。 */
  offlineReplayRef?: { current: TacticsOfflineReplayController | null };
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

interface FacingDragState {
  kind: 'facing';
  actorId: string;
  pointerId: number;
}

interface DiveTargetDragState {
  kind: 'dive-target';
  cueId: string;
  actorId: string;
  pointerId: number;
}

interface FlightArcDragState {
  kind: 'flight-arc';
  ballId: string;
  segmentIndex: number;
  pointerId: number;
  startArcHeight: number;
  startPlaneY: number;
}

type DragState = ActorDragState | WaypointDragState | FacingDragState | DiveTargetDragState | FlightArcDragState;

interface CanvasHandlers {
  onSelectActor: (id: string | null) => void;
  onMoveActor: (id: string, point: TacticPoint) => void;
  onMoveWaypoint: (id: string, time: number, point: TacticPoint) => void;
  onAddAt: (tool: Exclude<TacticsTool, 'select'>, point: TacticPoint) => void;
  onSetActorFacing?: (actorId: string, facingRad: number) => void;
  onSetDiveTarget?: (cueId: string, target: { dx: number; dz: number }) => void;
  onPreviewTime?: (time: number) => void;
  onSetFlightArcHeight?: (segmentIndex: number, arcHeight: number) => void;
}

interface WaypointHandle {
  actorId: string;
  time: number;
  group: THREE.Group;
}

const FIELD_LINE_Y = 0.075;
/** 草地条带顶面高度为 0.015，球员外组基准直接贴草，鞋底不悬空。 */
const PLAYER_Y = 0.015;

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

  // 连续草地裙边：向球门后方延伸草坪，球门底网与支撑落在同一片草地上（不再露出深色底座台阶）。
  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(length + 12, width + 12),
    new THREE.MeshStandardMaterial({ color: isFutsal ? '#0D3F63' : '#155B42', roughness: 0.95, metalness: 0 }),
  );
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = 0.008;
  apron.receiveShadow = true;
  group.add(apron);

  const surround = new THREE.Mesh(
    new THREE.PlaneGeometry(length + 320, width + 300),
    new THREE.MeshBasicMaterial({ color: '#0d2b22' }),
  );
  surround.rotation.x = -Math.PI / 2;
  surround.position.y = -0.02;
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
    new THREE.CylinderGeometry(0.36, 0.36, 1.9, 8),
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
    new THREE.RingGeometry(0.38, 0.48, 48),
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
  label.scale.set(0.5 * overlayScale, 0.5 * overlayScale, 1);
  label.position.y = PHYSICAL_PLAYER_HEIGHT_M + 0.34;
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
  void scale;
  const group = new THREE.Group();
  group.userData.actorId = actor.id;
  group.userData.kind = actor.kind;
  group.userData.ballRadius = radius;

  // 地面柔和投影（每帧抵消球抬升高度使其贴地），半径按真实球半径计算。
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(radius * 1.45, 32),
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

  // 细地面识别环（覆盖层而非放大球体本身）：常显低透明度细环帮助在草地上辨认真实尺寸足球。
  const halo = new THREE.Mesh(
    new THREE.RingGeometry(radius * 1.45, radius * 1.82, 40),
    new THREE.MeshBasicMaterial({
      color: '#F7F4EA',
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = 0.066 - BALL_GROUND_Y;
  halo.renderOrder = 3;
  halo.raycast = () => {};
  group.add(halo);
  group.userData.ballGroundHalo = halo;

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(radius * 2.1, radius * 2.75, 40),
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
  // 拾取代理按真实球半径贴近取值（不做数米宽的隐形大胶囊抢点击），触屏仍可稳定点中。
  const hitRadius = Math.max(radius * 2.2, 0.24);
  const hitProxy = new THREE.Mesh(
    new THREE.CylinderGeometry(hitRadius, hitRadius, Math.max(0.36, radius * 3), 12),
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


/** 在选中球员脚下构建身体朝向拖动环（透明放大环带作 ≥44px 触控热区，外圈细环+箭头清楚指示朝向）。 */
function createFacingGizmo(): {
  group: THREE.Group;
  ringMaterial: THREE.MeshBasicMaterial;
  arrowMaterial: THREE.MeshBasicMaterial;
} {
  const group = new THREE.Group();
  group.visible = false;
  group.name = 'facing-gizmo';
  const ringMaterial = new THREE.MeshBasicMaterial({ color: '#F2C230', transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false });
  const arrowMaterial = new THREE.MeshBasicMaterial({ color: '#F2C230', transparent: true, opacity: 0.95, depthWrite: false });
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.14, 1.24, 64), ringMaterial);
  ring.rotation.x = -Math.PI / 2;
  ring.renderOrder = 6;
  group.add(ring);

  // 方向箭杆与箭头：本地 +Z 为面朝方向（与 rotation.y = facing 完全一致）
  const bar = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.78), arrowMaterial);
  bar.rotation.x = -Math.PI / 2;
  bar.position.set(0, 0.004, 0.95);
  bar.renderOrder = 6;
  group.add(bar);
  const head = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.36, 3), arrowMaterial);
  head.rotation.x = Math.PI / 2; // 圆锥尖朝 +Z? ConeGeometry 尖朝 +Y；rotation.x=+π/2 把 +Y 转到 +Z
  head.position.set(0, 0.008, 1.42);
  head.renderOrder = 6;
  group.add(head);

  // 正面大旋钮方便一眼识别可拖点
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.14, 16, 12), arrowMaterial);
  knob.position.set(0, 0.09, 1.58);
  knob.renderOrder = 7;
  group.add(knob);

  // 不可见热区：宽环带（覆盖整圈任意角度）+ 旋钮外放大球（触控 ≥44px）
  const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, colorWrite: false, depthWrite: false });
  const band = new THREE.Mesh(new THREE.TorusGeometry(1.2, 0.15, 8, 48), hitMat);
  band.rotation.x = Math.PI / 2;
  band.userData.facingHandle = true;
  group.add(band);
  const frontHandle = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.36, 16), hitMat);
  frontHandle.position.set(0, 0.1, 1.58);
  frontHandle.userData.facingHandle = true;
  group.add(frontHandle);
  return { group, ringMaterial, arrowMaterial };
}

/** 在扑救起点构建可拖拽的世界空间目标箭头与高度指示球。 */
function createDiveTargetGizmo(): {
  group: THREE.Group;
  shaft: THREE.Mesh;
  head: THREE.Mesh;
  stem: THREE.Mesh;
  ball: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  groundTipAnchor: THREE.Object3D;
  heightTipAnchor: THREE.Object3D;
} {
  const group = new THREE.Group();
  group.visible = false;
  group.name = 'dive-target-gizmo';
  const material = new THREE.MeshBasicMaterial({ color: '#38BDF8', transparent: true, opacity: 0.92, depthWrite: false });

  // 单位长度 1 沿 +Z 的地面箭杆，通过 scale.z 拉伸
  const shaftFixed = new THREE.PlaneGeometry(0.16, 1);
  shaftFixed.rotateX(-Math.PI / 2); // 面躺平在 XZ 平面，长度沿 Z，范围 z∈[-0.5,0.5]
  shaftFixed.translate(0, 0, 0.5); // 平移到 z∈[0,1]
  const shaft = new THREE.Mesh(shaftFixed, material);
  shaft.renderOrder = 6;
  group.add(shaft);

  const head = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.4, 4), material);
  head.rotation.x = Math.PI / 2;
  head.renderOrder = 6;
  group.add(head);

  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1, 8), material);
  group.add(stem);
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.14, 18, 14), material);
  ball.renderOrder = 7;
  group.add(ball);

  const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, colorWrite: false, depthWrite: false });
  // 触控热区 1：高度指示球附近的大球（约 1.3m 直径，手机上极易点中且 ≥44px）
  const heightHit = new THREE.Mesh(new THREE.SphereGeometry(0.48, 12, 10), hitMat);
  heightHit.name = 'dive-height-hit';
  heightHit.userData.diveTargetHandle = true;
  group.add(heightHit);
  // 触控热区 2：地面箭头尖端附近的放大圆柱（方便在平视/俯视下拖地面点）
  const groundHit = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.34, 16), hitMat);
  groundHit.name = 'dive-ground-hit';
  groundHit.userData.diveTargetHandle = true;
  group.add(groundHit);

  const groundTipAnchor = new THREE.Object3D();
  groundTipAnchor.name = 'dive-ground-anchor';
  group.add(groundTipAnchor);
  const heightTipAnchor = new THREE.Object3D();
  heightTipAnchor.name = 'dive-height-anchor';
  group.add(heightTipAnchor);

  return { group, shaft, head, stem, ball, material, groundTipAnchor, heightTipAnchor };
}

function pickCueForDiveGizmo(
  scenario: TacticScenario,
  selectedId: string | null,
  selectedCueId: string | null,
  time: number,
): { cue: TacticActionCue; actor: TacticActor } | null {
  const cues = scenario.actionCues ?? [];
  if (selectedCueId) {
    const explicitCue = cues.find((c) => c.id === selectedCueId && c.kind === 'goalkeeper-dive');
    if (explicitCue) {
      const actor = scenario.actors.find((a) => a.id === explicitCue.actorId && a.kind === 'player' && a.isGoalkeeper);
      if (actor) return { cue: explicitCue, actor };
    }
  }
  if (!selectedId) return null;
  const selectedActor = scenario.actors.find((a) => a.id === selectedId && a.kind === 'player' && a.isGoalkeeper);
  if (!selectedActor) return null;
  const ownDives = cues.filter((c) => c.kind === 'goalkeeper-dive' && c.actorId === selectedId);
  if (!ownDives.length) return null;
  const active = ownDives.find((c) => time >= c.startTime && time <= c.endTime);
  if (active) return { cue: active, actor: selectedActor };
  if (ownDives.length === 1) return { cue: ownDives[0], actor: selectedActor };
  // 多个扑救且当前不在片段内：优先最近接触时刻的一条，避免满屏多组手柄
  const nearest = [...ownDives].sort((a, b) => Math.abs(a.contactTime - time) - Math.abs(b.contactTime - time))[0];
  return nearest ? { cue: nearest, actor: selectedActor } : null;
}

/** 足球选中球路段的弧顶高度拖拽手柄：金色高度球 + 地面参考立杆 + 实时米数标签，向上/下拖动改弧顶。 */
function createFlightArcGizmo() {
  const group = new THREE.Group();
  group.visible = false;
  group.name = 'flight-arc-gizmo';
  const material = new THREE.MeshBasicMaterial({ color: '#F2C230', transparent: true, opacity: 0.95, depthWrite: false });

  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1, 8), material);
  group.add(stem);

  const leaderGeo = new THREE.CylinderGeometry(0.014, 0.014, 1, 8);
  leaderGeo.rotateX(Math.PI / 2);
  leaderGeo.translate(0, 0, 0.5);
  const leader = new THREE.Mesh(leaderGeo, material);
  group.add(leader);

  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.16, 18, 14), material);
  ball.renderOrder = 12;
  group.add(ball);

  const groundRing = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.31, 32), material);
  groundRing.rotation.x = -Math.PI / 2;
  group.add(groundRing);

  // 实时高度标签 Sprite（CanvasTexture 缓存文本，仅数值变化时重绘）
  const cv = document.createElement('canvas');
  cv.width = 320; cv.height = 96;
  const tex = new THREE.CanvasTexture(cv);
  tex.minFilter = THREE.LinearFilter;
  const spriteMat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
  const labelSprite = new THREE.Sprite(spriteMat);
  labelSprite.scale.set(1.4, 0.42, 1);
  labelSprite.renderOrder = 30;
  group.add(labelSprite);

  let lastText = '';
  const setLabel = (text: string) => {
    if (text === lastText) return;
    lastText = text;
    const ctx = cv.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.fillStyle = 'rgba(13, 43, 34, 0.92)';
      ctx.beginPath();
      ctx.roundRect(8, 10, cv.width - 16, cv.height - 20, 24);
      ctx.fill();
      ctx.strokeStyle = '#F2C230';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = '#F8FAFC';
      ctx.font = 'bold 34px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, cv.width / 2, cv.height / 2 + 1);
      tex.needsUpdate = true;
    }
  };

  const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, colorWrite: false, depthWrite: false });
  const hitBall = new THREE.Mesh(new THREE.SphereGeometry(0.64, 12, 10), hitMat);
  hitBall.name = 'flight-arc-hit';
  hitBall.userData.flightArcHandle = true;
  group.add(hitBall);

  return { group, stem, leader, ball, groundRing, labelSprite, hitBall, setLabel };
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
      group.rotation.y = actorBodyFacingAt(actor, time, group.rotation.y);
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
            dashSize: 1.15,
            gapSize: 0.85,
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
          const arcPoints = ballFlightArcPreviewPoints(actor, segIndex, TACTIC_PITCHES[mode].ballVisualRadius, 32);
          if (arcPoints.length < 2) continue;
          const arcGeo = new THREE.BufferGeometry().setFromPoints(arcPoints);
          const arcLine = new THREE.Line(
            arcGeo,
            new THREE.LineBasicMaterial({
              color: selected ? '#67E8F9' : '#2DD4BF',
              transparent: true,
              opacity: selected ? 0.98 : 0.7,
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
      const coreGeometry = new THREE.SphereGeometry(0.085, 16, 12);
      const coreMaterial = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
        depthWrite: false,
      });
      const haloGeometry = new THREE.TorusGeometry(0.16, 0.018, 8, 32);
      const haloMaterial = new THREE.MeshBasicMaterial({
        color: actor.team === 'ball' ? accent : '#F4F7F2',
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        depthWrite: false,
      });
      const hitGeometry = new THREE.CylinderGeometry(0.5, 0.5, 0.3, 16);
      const hitMaterial = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
        colorWrite: false,
      });
      for (const waypoint of actor.waypoints) {
        const handleGroup = new THREE.Group();
        handleGroup.position.set(waypoint.x, 0.11, waypoint.y);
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
      const markerGeometry = new THREE.SphereGeometry(0.05, 10, 8);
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
  const elevation = THREE.MathUtils.degToRad(portrait ? 38 : 35);
  // 让整块球场完整落在画面里且留出适度边距，避免透视畸变与大片虚空背景。
  const projectedDepth = visibleDepth * Math.sin(elevation) + 5 * Math.cos(elevation);
  const distance = Math.max(
    (visibleWidth * 0.62) / Math.max(0.05, Math.tan(hFov / 2)),
    (projectedDepth * 0.64) / Math.max(0.05, Math.tan(vFov / 2)),
  );
  const horizontal = Math.cos(elevation) * distance;
  const vertical = Math.sin(elevation) * distance;
  if (portrait) camera.position.set(horizontal, vertical, 0);
  else camera.position.set(0, vertical, horizontal);
  controls.target.set(0, 0, 0);
  controls.minDistance = 2;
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
  selectedCueId = null,
  onSetActorFacing,
  onSetDiveTarget,
  onPreviewTime,
  selectedBallSegmentIndex = 0,
  onSetFlightArcHeight,
  offlineReplayRef,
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
  const facingGizmoRef = useRef<ReturnType<typeof createFacingGizmo> | null>(null);
  const diveGizmoRef = useRef<ReturnType<typeof createDiveTargetGizmo> | null>(null);
  const flightArcGizmoRef = useRef<ReturnType<typeof createFlightArcGizmo> | null>(null);
  const syncGizmosRef = useRef<((time: number) => void) | null>(null);
  const playerTemplateRef = useRef<PlayerTemplate | null>(null);
  const resetCameraRef = useRef<(() => void) | null>(null);
  const goalScaleCameraRef = useRef<(() => void) | null>(null);
  const focusRegionRef = useRef<((req: TacticsFocusRequest) => void) | null>(null);
  const contactEvaluatorRef = useRef<ReturnType<typeof createContactEvaluator> | null>(null);
  const contactReportsKeyRef = useRef('');
  const onContactReportsChangeRef = useRef(onContactReportsChange);
  onContactReportsChangeRef.current = onContactReportsChange;
  const draggingRef = useRef<DragState | null>(null);
  const dragPointRef = useRef<TacticPoint | null>(null);
  const handlersRef = useRef<CanvasHandlers>({ onSelectActor, onMoveActor, onMoveWaypoint, onAddAt });
  const stateRef = useRef({ scenario, currentTime, selectedId, selectedCueId, selectedBallSegmentIndex, tool });
  const [ready, setReady] = useState(false);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [playerTemplateStatus, setPlayerTemplateStatus] = useState<'loading' | 'ready' | 'failed'>('loading');

  handlersRef.current = { onSelectActor, onMoveActor, onMoveWaypoint, onAddAt, onSetActorFacing, onSetDiveTarget, onPreviewTime, onSetFlightArcHeight };
  stateRef.current = { scenario, currentTime, selectedId, selectedCueId, selectedBallSegmentIndex, tool };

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
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 1200);
    scene.background = new THREE.Color('#0d2b22');
    scene.fog = new THREE.Fog('#0d2b22', 95, 285);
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
    goalScaleCameraRef.current = () => {
      // 从场内球门斜前方平视（非球网背后）看球门与禁区，直观展示球门、球员和足球的真实尺度关系。
      const pitch = TACTIC_PITCHES[stateRef.current.scenario.mode];
      const side = controls.target.x > 2 ? 1 : -1;
      const goalX = side * (pitch.length / 2);
      controls.target.set(goalX - side * 2.2, 1.25, 0);
      camera.position.set(goalX - side * 16.5, 3.9, 7.8);
      controls.minDistance = 1.5;
      controls.update();
      camera.updateMatrixWorld(true);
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

    const facingGizmo = createFacingGizmo();
    scene.add(facingGizmo.group);
    facingGizmoRef.current = facingGizmo;
    const diveGizmo = createDiveTargetGizmo();
    scene.add(diveGizmo.group);
    diveGizmoRef.current = diveGizmo;
    const flightArcGizmo = createFlightArcGizmo();
    scene.add(flightArcGizmo.group);
    flightArcGizmoRef.current = flightArcGizmo;
    const flightDragPlane = new THREE.Plane();
    let lastFacingKey = '';
    let lastDiveKey = '';

    const syncDirectionGizmos = (time: number) => {
      const st = stateRef.current;
      const sc = st.scenario;
      const isSelect = st.tool === 'select';
      const selectedActor = isSelect
        ? sc.actors.find((a) => a.id === st.selectedId && a.kind === 'player')
        : undefined;

      // 1. 身体朝向拖动环
      const pSel = selectedActor ? actorPointAt(selectedActor, time) : null;
      if (selectedActor && pSel) {
        const f = actorBodyFacingAt(selectedActor, time, facingGizmo.group.rotation.y);
        facingGizmo.group.visible = true;
        facingGizmo.group.position.set(pSel.x, 0.055, pSel.y);
        facingGizmo.group.rotation.y = f;
        const col = Number.isFinite(selectedActor.facing) ? '#F2C230' : '#7DD3FC';
        if (lastFacingKey !== col) {
          lastFacingKey = col;
          facingGizmo.ringMaterial.color.set(col);
          facingGizmo.arrowMaterial.color.set(col);
        }
      } else {
        facingGizmo.group.visible = false;
      }

      // 2. 扑救目标世界方向箭头 + 高度指示球
      const diveInfoPair = isSelect ? pickCueForDiveGizmo(sc, st.selectedId, st.selectedCueId, time) : null;
      if (diveInfoPair) {
        const { cue, actor: gk } = diveInfoPair;
        // 若选中的动作不属于当前选中球员（例如从时间轴点选后切了选中态），仍然展示该动作门将的目标手柄
        const gp = actorPointAt(gk, time);
        if (gp) {
          const info = resolveDiveDirection(gk, cue);
          const level: TacticDiveHeightLevel = cue.heightLevel === 'high' || cue.heightLevel === 'low' ? cue.heightLevel : 'mid';
          // 视觉箭头固定伸到朝向环（r=1.2m）之外（至少 2.35m），方向严格取自目标向量；避免手柄与朝向环重叠误抓。
          const reach = cue.diveTarget
            ? Math.max(2.35, Math.min(4.5, Math.hypot(cue.diveTarget.dx, cue.diveTarget.dz)))
            : 2.35;
          const hY = DIVE_CONTACT_HEIGHT_M[level];
          diveGizmo.group.visible = true;
          diveGizmo.group.position.set(gp.x, 0.06, gp.y);
          diveGizmo.group.rotation.y = info.effectiveWorldYawRad;
          diveGizmo.shaft.scale.z = Math.max(0.2, reach - 0.2);
          diveGizmo.head.position.set(0, 0.012, reach);
          diveGizmo.stem.scale.y = hY;
          diveGizmo.stem.position.set(0, hY / 2, reach);
          diveGizmo.ball.position.set(0, hY, reach);
          diveGizmo.groundTipAnchor.position.set(0, 0.05, reach);
          diveGizmo.heightTipAnchor.position.set(0, hY, reach);
          const hitH = diveGizmo.group.getObjectByName('dive-height-hit');
          if (hitH) hitH.position.set(0, hY, reach);
          const hitG = diveGizmo.group.getObjectByName('dive-ground-hit');
          if (hitG) hitG.position.set(0, 0.1, reach);
          const color = info.clamped ? '#F59E0B' : '#38BDF8';
          if (lastDiveKey !== color + ':' + (cue.diveTarget ? '1' : '0')) {
            lastDiveKey = color + ':' + (cue.diveTarget ? '1' : '0');
            diveGizmo.material.color.set(color);
            diveGizmo.material.opacity = cue.diveTarget ? 0.95 : 0.78;
          }
          diveGizmo.group.userData.cueId = cue.id;
          diveGizmo.group.userData.actorId = gk.id;
        } else {
          diveGizmo.group.visible = false;
        }
      } else {
        diveGizmo.group.visible = false;
      }
      // 3. 足球选中球路段的弧顶高度拖拽手柄（选中飞行段或地面段均可直接拖起空中传球）
      const selBall = isSelect ? sc.actors.find((a) => a.id === st.selectedId && a.kind === 'ball') : undefined;
      if (selBall && selBall.waypoints.length >= 2) {
        const segCount = selBall.waypoints.length - 1;
        const segIdx = Math.min(Math.max(0, Math.trunc(st.selectedBallSegmentIndex ?? 0)), segCount - 1);
        const sortedBall: TacticActor = { ...selBall, waypoints: [...selBall.waypoints].sort((a, b) => a.t - b.t) };
        const from = sortedBall.waypoints[segIdx];
        const to = sortedBall.waypoints[segIdx + 1];
        const radius = TACTIC_PITCHES[sc.mode].ballVisualRadius;
        let hx: number, hy: number, hz: number;
        if (from.flight) {
          const pts = ballFlightArcPreviewPoints(sortedBall, segIdx, radius, 32);
          const mid = pts[Math.floor(pts.length / 2)] ?? pts[0];
          hx = mid.x; hy = mid.y; hz = mid.z;
        } else {
          const previewArc = defaultFlightArcHeight(sc.mode, from, to);
          hx = (from.x + to.x) / 2;
          hy = BALL_GROUND_Y + previewArc + radius;
          hz = (from.y + to.y) / 2;
        }
        // 侧移到弧线旁 1.8m 处（垂直于水平飞行方向），通过水平引线指向真正弧顶，绝不遮挡足球本体与弧线
        const LATERAL = 1.8;
        const sdx = to.x - from.x, sdz = to.y - from.y;
        const slen = Math.hypot(sdx, sdz) || 1;
        const px = -sdz / slen, pz = sdx / slen;
        const bx = hx + px * LATERAL, bz = hz + pz * LATERAL;
        // 手柄组本地 +Z 指向真正弧顶方向 (-px, -pz)
        flightArcGizmo.group.visible = true;
        flightArcGizmo.group.position.set(bx, 0.06, bz);
        flightArcGizmo.group.rotation.y = Math.atan2(-px, -pz);
        const hAbove = Math.max(0.05, hy - 0.06);
        flightArcGizmo.stem.scale.y = hAbove;
        flightArcGizmo.stem.position.y = hAbove / 2;
        flightArcGizmo.leader.scale.z = LATERAL;
        flightArcGizmo.leader.position.y = hAbove;
        flightArcGizmo.ball.position.y = hAbove;
        flightArcGizmo.hitBall.position.y = hAbove;
        flightArcGizmo.labelSprite.position.y = hAbove + 0.36;
        const arcVal = from.flight ? (from.arcHeight ?? defaultFlightArcHeight(sc.mode, from, to)) : defaultFlightArcHeight(sc.mode, from, to);
        flightArcGizmo.setLabel(`弧顶 ${arcVal.toFixed(2)}m`);
        flightArcGizmo.group.userData.segmentIndex = segIdx;
        flightArcGizmo.group.userData.ballId = selBall.id;
      } else {
        flightArcGizmo.group.visible = false;
      }
    };
    syncGizmosRef.current = syncDirectionGizmos;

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
    const pickFacingHandle = (): boolean => {
      const g = facingGizmoRef.current;
      if (!g || !g.group.visible) return false;
      const hits = raycaster.intersectObject(g.group, true);
      return hits.some((hit) => hit.object.userData.facingHandle === true);
    };
    const pickFlightArcHandle = (): boolean => {
      const g = flightArcGizmoRef.current;
      if (!g || !g.group.visible) return false;
      const hits = raycaster.intersectObject(g.group, true);
      return hits.some((hit) => hit.object.userData.flightArcHandle === true);
    };
    const pickDiveTargetHandle = (): boolean => {
      const g = diveGizmoRef.current;
      if (!g || !g.group.visible) return false;
      const hits = raycaster.intersectObject(g.group, true);
      return hits.some((hit) => hit.object.userData.diveTargetHandle === true);
    };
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
      // 优先拾取方向类 3D 手柄（避免被球员蒙皮网格或轨迹点挡住）
      if (pickFlightArcHandle() && flightArcGizmoRef.current) {
        const ballId = String(flightArcGizmoRef.current.group.userData.ballId ?? '');
        const segIdx = Number(flightArcGizmoRef.current.group.userData.segmentIndex ?? 0);
        const ball = stateRef.current.scenario.actors.find((a) => a.id === ballId && a.kind === 'ball');
        if (ball) {
          const sorted = [...ball.waypoints].sort((a, b) => a.t - b.t);
          const from = sorted[segIdx];
          const to = sorted[segIdx + 1];
          const curArc = from && from.flight ? (from.arcHeight ?? defaultFlightArcHeight(stateRef.current.scenario.mode, from, to)) : (from && to ? defaultFlightArcHeight(stateRef.current.scenario.mode, from, to) : 1);
          // 构建垂直于视线水平方向的立面作为拖动平面：手在屏幕上上下移 1m 对应物理弧顶改 1m
          const center = flightArcGizmoRef.current.ball.getWorldPosition(new THREE.Vector3());
          const normal = camera.position.clone().sub(center);
          normal.y = 0;
          if (normal.lengthSq() < 1e-6) normal.set(0, 0, 1);
          normal.normalize();
          flightDragPlane.setFromNormalAndCoplanarPoint(normal, center);
          updatePointer(event);
          const hitPt = raycaster.ray.intersectPlane(flightDragPlane, new THREE.Vector3());
          if (hitPt) {
            event.preventDefault();
            event.stopPropagation();
            controls.enabled = false;
            try { renderer.domElement.setPointerCapture(event.pointerId); } catch { /* noop */ }
            draggingRef.current = { kind: 'flight-arc', ballId, segmentIndex: segIdx, pointerId: event.pointerId, startArcHeight: curArc, startPlaneY: hitPt.y };
            dragPointRef.current = null;
            renderer.domElement.style.cursor = 'ns-resize';
            return;
          }
        }
      }
      if (pickDiveTargetHandle() && diveGizmoRef.current) {
        const cueId = String(diveGizmoRef.current.group.userData.cueId ?? '');
        const actorId = String(diveGizmoRef.current.group.userData.actorId ?? '');
        const cue = stateRef.current.scenario.actionCues?.find((c) => c.id === cueId);
        event.preventDefault();
        event.stopPropagation();
        controls.enabled = false;
        try { renderer.domElement.setPointerCapture(event.pointerId); } catch { /* noop */ }
        draggingRef.current = { kind: 'dive-target', cueId, actorId, pointerId: event.pointerId };
        dragPointRef.current = null;
        renderer.domElement.style.cursor = 'grabbing';
        handlersRef.current.onSelectActor(actorId);
        if (cue) handlersRef.current.onPreviewTime?.(cue.contactTime);
        return;
      }
      if (pickFacingHandle() && facingGizmoRef.current) {
        const actorId = stateRef.current.selectedId;
        const actor = actorId ? stateRef.current.scenario.actors.find((a) => a.id === actorId && a.kind === 'player') : null;
        const gp = actor ? actorPointAt(actor, stateRef.current.currentTime) : null;
        if (actor && gp) {
          event.preventDefault();
          event.stopPropagation();
          controls.enabled = false;
          try { renderer.domElement.setPointerCapture(event.pointerId); } catch { /* noop */ }
          draggingRef.current = { kind: 'facing', actorId: actor.id, pointerId: event.pointerId };
          dragPointRef.current = null;
          renderer.domElement.style.cursor = 'grabbing';
          return;
        }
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
        if (drag.kind === 'flight-arc') {
          const hitV = raycaster.ray.intersectPlane(flightDragPlane, new THREE.Vector3());
          if (!hitV) return;
          const dy = hitV.y - drag.startPlaneY;
          const nextArc = drag.startArcHeight + dy;
          handlersRef.current.onSetFlightArcHeight?.(drag.segmentIndex, Number(nextArc.toFixed(2)));
          return;
        }
        if (!raycaster.ray.intersectPlane(groundPlane, planeHit)) return;
        if (drag.kind === 'facing') {
          const actor = stateRef.current.scenario.actors.find((a) => a.id === drag.actorId && a.kind === 'player');
          const gp = actor ? actorPointAt(actor, stateRef.current.currentTime) : null;
          if (!actor || !gp) return;
          const dx = planeHit.x - gp.x;
          const dz = planeHit.z - gp.y;
          if (dx * dx + dz * dz < 0.06) return;
          const angle = Math.atan2(dx, dz);
          const group = actorObjectsRef.current.get(drag.actorId);
          if (group) group.rotation.y = angle;
          handlersRef.current.onSetActorFacing?.(drag.actorId, angle);
          return;
        }
        if (drag.kind === 'dive-target') {
          const actor = stateRef.current.scenario.actors.find((a) => a.id === drag.actorId && a.kind === 'player');
          const gp = actor ? actorPointAt(actor, stateRef.current.currentTime) : null;
          if (!actor || !gp) return;
          const dx = planeHit.x - gp.x;
          const dz = planeHit.z - gp.y;
          if (dx * dx + dz * dz < 0.08) return;
          handlersRef.current.onSetDiveTarget?.(drag.cueId, { dx, dz });
          return;
        }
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
      const overGizmo = stateRef.current.tool === 'select' && (pickFlightArcHandle() || pickDiveTargetHandle() || pickFacingHandle());
      renderer.domElement.style.cursor =
        stateRef.current.tool === 'select'
          ? overGizmo || pickWaypoint() || pickActor()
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
      if (point && (drag.kind === 'waypoint' || drag.kind === 'actor')) {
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
    let offlineRenderActive = false;
    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver((entries) => {
            inView = entries[0]?.isIntersecting ?? true;
          })
        : null;
    intersectionObserver?.observe(host);
    const render = () => {
      frameId = requestAnimationFrame(render);
      if (!inView || offlineRenderActive) return;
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
      syncDirectionGizmos(stateRef.current.currentTime);
      renderer.render(scene, camera);
    };
    render();
    setReady(true);

    const offlineReplayController: TacticsOfflineReplayController = {
      startOfflineReplayRender: (dims) => {
        const width = Math.round(dims.width);
        const height = Math.round(dims.height);
        if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 16) {
          throw new Error('导出视频分辨率无效。');
        }
        // 使用点击导出瞬间的规范化场景快照，导出过程中外部场景变化不影响本次视频
        const scSnapshot = normalizeTacticScenario(stateRef.current.scenario, { strictActionCues: true });
        if (!scSnapshot.actors.some((a) => a.kind === 'player') && scSnapshot.actors.length === 0) {
          throw new Error('当前场景没有可导出的回放内容。');
        }

        // 锁定点击导出瞬间的镜头视角（位置 + 完整朝向四元数 + 垂直视场角），画幅固定为 width:height 不拉伸
        controls.update();
        camera.updateMatrixWorld(true);
        const exportCamera = new THREE.PerspectiveCamera(camera.fov, width / height, camera.near, camera.far);
        exportCamera.position.copy(camera.position);
        exportCamera.quaternion.copy(camera.quaternion);
        exportCamera.up.copy(camera.up);
        exportCamera.aspect = width / height;
        exportCamera.updateProjectionMatrix();
        exportCamera.updateMatrixWorld(true);

        // 导出期间锁定主沙盘交互控制并挂起主画布重复绘制，避免与离屏渲染争 GPU
        offlineRenderActive = true;
        const previousControlsEnabled = controls.enabled;
        controls.enabled = false;

        // 会话开始时一次收集所有需隐藏的编辑器覆盖物根组及初始 visible；导出逐帧零分配置 false，结束时原样还原
        const overlayTargets: Array<{ obj: THREE.Object3D; visible: boolean }> = [];
        const overlaySet = new Set<THREE.Object3D>();
        const collectOverlay = (obj: THREE.Object3D | undefined | null) => {
          if (!obj || overlaySet.has(obj)) return;
          overlaySet.add(obj);
          overlayTargets.push({ obj, visible: obj.visible });
          obj.visible = false;
        };
        collectOverlay(pathsGroup);
        collectOverlay(facingGizmo.group);
        collectOverlay(diveGizmo.group);
        collectOverlay(flightArcGizmo.group);
        for (const group of actorObjectsRef.current.values()) {
          collectOverlay(group.userData.selectionRing as THREE.Object3D | undefined);
          collectOverlay(group.userData.ballDropLine as THREE.Object3D | undefined);
          collectOverlay(group.userData.ballGroundHalo as THREE.Object3D | undefined);
          // 保留号码牌 Sprite（正常回放标识）与地面柔和投影 ballShadow
        }
        const hideEditorOverlays = () => {
          for (let i = 0; i < overlayTargets.length; i++) overlayTargets[i].obj.visible = false;
        };
        hideEditorOverlays();

        // 消除静止球员自动朝向的 fallback 残留（使任意时刻姿态只取决于时间 t）
        for (const actor of scSnapshot.actors) {
          if (actor.kind !== 'player') continue;
          const g = actorObjectsRef.current.get(actor.id);
          if (g) g.rotation.y = actorBodyFacingAt(actor, 0, 0);
        }

        const target = new THREE.WebGLRenderTarget(width, height, {
          samples: 4,
          depthBuffer: true,
          stencilBuffer: false,
        });
        target.texture.colorSpace = THREE.SRGBColorSpace;

        const canvas2d = document.createElement('canvas');
        canvas2d.width = width;
        canvas2d.height = height;
        const ctx = canvas2d.getContext('2d', { alpha: false });
        if (!ctx) {
          target.dispose();
          controls.enabled = previousControlsEnabled;
          throw new Error('当前浏览器无法创建视频帧画布。');
        }
        const imageData = ctx.createImageData(width, height);
        const pixels = new Uint8Array(width * height * 4);
        const rowBytes = width * 4;
        const pitchSpec = TACTIC_PITCHES[scSnapshot.mode];

        let disposed = false;
        const renderAtTime = (timeSeconds: number) => {
          if (disposed) throw new Error('导出会话已结束。');
          const t = Math.max(0, Math.min(scSnapshot.duration, timeSeconds));
          syncActorPositions(scSnapshot.actors, actorObjectsRef.current, t, null);
          updateBallRolling(scSnapshot.actors, actorObjectsRef.current, t, pitchSpec.ballVisualRadius, null);
          updatePlayerAnimations(scSnapshot.actors, actorObjectsRef.current, t, scSnapshot.actionCues);
          scene.updateMatrixWorld(true);

          // 每次渲染前在同一同步块内重新隐藏辅助物，杜绝主 RAF 循环中途改回 visible
          hideEditorOverlays();

          const previousToneMapping = renderer.toneMapping;
          renderer.setRenderTarget(target);
          renderer.render(scene, exportCamera);
          renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
          renderer.setRenderTarget(null);
          renderer.toneMapping = previousToneMapping;

          for (let y = 0; y < height; y++) {
            const srcRow = (height - 1 - y) * rowBytes;
            imageData.data.set(pixels.subarray(srcRow, srcRow + rowBytes), y * rowBytes);
          }
          ctx.putImageData(imageData, 0, 0);
          return canvas2d;
        };

        let restoreDone = false;
        const dispose = () => {
          if (restoreDone) return;
          restoreDone = true;
          disposed = true;
          offlineRenderActive = false;
          try {
            renderer.setRenderTarget(null);
            target.dispose();
          } catch { /* 忽略释放阶段异常 */ }
          // 恢复辅助物各自的原始 visible 值
          for (let i = 0; i < overlayTargets.length; i++) {
            overlayTargets[i].obj.visible = overlayTargets[i].visible;
          }
          overlayTargets.length = 0;
          controls.enabled = previousControlsEnabled;
          // 立即按当前主状态同步主场景一次，屏幕画面无缝回到原时刻
          const live = stateRef.current;
          const liveTime = live.currentTime;
          syncActorPositions(live.scenario.actors, actorObjectsRef.current, liveTime, draggingRef.current?.kind === 'actor' ? draggingRef.current.actorId : null);
          updateBallRolling(live.scenario.actors, actorObjectsRef.current, liveTime, TACTIC_PITCHES[live.scenario.mode].ballVisualRadius, null);
          updatePlayerAnimations(live.scenario.actors, actorObjectsRef.current, liveTime, live.scenario.actionCues);
          syncDirectionGizmos(liveTime);
          for (const [id, group] of actorObjectsRef.current) {
            const ring = group.userData.selectionRing as THREE.Object3D | undefined;
            if (ring) ring.visible = id === live.selectedId;
          }
          scene.updateMatrixWorld(true);
          controls.update();
          camera.updateMatrixWorld(true);
          renderer.render(scene, camera);
        };

        return { renderAtTime, dispose };
      },
    };
    if (offlineReplayRef) offlineReplayRef.current = offlineReplayController;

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
        scaleCalibration?: (playerId: string, goalSide?: -1 | 1) => unknown;
        directionHandles?: () => unknown;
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
              let skinnedMeshCount = 0;
              let bodyBoxWorld: { minY: number; maxY: number } | null = null;
              const boneLocal: Record<string, number[]> = {};
              group?.traverse((object) => {
                const m = object as THREE.SkinnedMesh;
                if (m.isSkinnedMesh) {
                  skinnedMeshCount += 1;
                  if (object.userData.kitPart === 'body-kit') {
                    m.computeBoundingBox();
                    if (m.boundingBox) {
                      const wb = m.boundingBox.clone().applyMatrix4(m.matrixWorld);
                      bodyBoxWorld = { minY: wb.min.y, maxY: wb.max.y };
                    }
                  }
                }
                if (object.name.startsWith('Kit_')) {
                  kits.push(object.name);
                  const mesh = object as THREE.Mesh;
                  const material = mesh.material as THREE.MeshStandardMaterial | undefined;
                  if (material?.color) kitColors[object.name] = `#${material.color.getHexString()}`;
                  if (mesh.geometry) kitGeometryIds[object.name] = mesh.geometry.uuid;
                }
              });
              const modelRoot = group?.userData.modelRoot as THREE.Object3D | undefined;
              const palette = modelRoot?.userData.kitPalette as Record<string, string> | undefined;
              if (palette) {
                kitColors.shirt = palette.shirt;
                kitColors.shorts = palette.shorts;
                kitColors.socks = palette.socks;
                kitColors.boots = palette.boots;
                kitColors.gloves = palette.gloves || 'none';
              }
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
                singleSurfaceKit: Boolean(modelRoot?.userData.singleSurfaceKit),
                skinnedMeshCount,
                bodyBoxWorld,
                position: group?.position.toArray() ?? null,
                rotationY: group?.rotation.y ?? null,
                facing: actor.facing ?? null,
                visualYaw: (group?.userData.animator as { visual?: THREE.Object3D } | undefined)?.visual?.rotation.y ?? 0,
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
        scaleCalibration: (playerId, goalSide = -1) => {
          const pitch = TACTIC_PITCHES[stateRef.current.scenario.mode];
          const group = actorObjectsRef.current.get(playerId);
          const ballActor = stateRef.current.scenario.actors.find((a) => a.kind === 'ball');
          const ballGroup = ballActor ? actorObjectsRef.current.get(ballActor.id) : undefined;
          if (!group) return null;
          let bodyMesh: THREE.SkinnedMesh | null = null;
          group.traverse((o) => {
            if ((o as THREE.SkinnedMesh).isSkinnedMesh && o.userData.kitPart === 'body-kit') bodyMesh = o as THREE.SkinnedMesh;
          });
          if (!bodyMesh) return null;
          const body = bodyMesh as THREE.SkinnedMesh;
          body.computeBoundingBox();
          const worldBox = body.boundingBox!.clone().applyMatrix4(body.matrixWorld);
          const goalLineX = goalSide * (pitch.length / 2);
          const groundY = 0.015;
          const innerHalfW = pitch.goalWidth / 2;
          const innerL = new THREE.Vector3(goalLineX, pitch.goalHeight, -innerHalfW);
          const innerR = new THREE.Vector3(goalLineX, pitch.goalHeight, innerHalfW);
          const cbCenter = new THREE.Vector3(goalLineX, pitch.goalHeight, 0);
          const proj = (v: THREE.Vector3) => {
            const p = v.clone().project(camera);
            const r = renderer.domElement.getBoundingClientRect();
            return { x: r.left + (p.x + 1) * 0.5 * r.width, y: r.top + (1 - p.y) * 0.5 * r.height };
          };
          const playerHead = new THREE.Vector3(group.position.x, worldBox.max.y, group.position.z);
          const playerFoot = new THREE.Vector3(group.position.x, groundY, group.position.z);
          const ballR = pitch.ballVisualRadius;
          const ballCenter = ballGroup
            ? new THREE.Vector3(ballGroup.position.x, ballGroup.position.y + ballR, ballGroup.position.z)
            : new THREE.Vector3(goalLineX, ballR + groundY, 0);
          const goalGroundPt = new THREE.Vector3(goalLineX, groundY, 0);
          const scrInnerL = proj(innerL), scrInnerR = proj(innerR), scrCb = proj(cbCenter), scrGoalGround = proj(goalGroundPt);
          const scrHead = proj(playerHead), scrFoot = proj(playerFoot);
          // 沿屏幕水平主方向（Z 轴）投影球直径，不受相机沿 X 轴视线影响
          const scrBallL = proj(ballCenter.clone().add(new THREE.Vector3(0, 0, ballR)));
          const scrBallR = proj(ballCenter.clone().add(new THREE.Vector3(0, 0, -ballR)));
          return {
            world: {
              goalInsideWidth: pitch.goalWidth,
              goalClearHeight: pitch.goalHeight,
              postWidth: pitch.goalPostSize,
              playerHeightAboveGround: worldBox.max.y - groundY,
              playerHeadTopWorldY: worldBox.max.y,
              playerBottomWorldY: worldBox.min.y,
              ballRadius: ballR,
              ballDiameter: ballR * 2,
              goalToCrossbarRatioVsPlayer: pitch.goalHeight / (worldBox.max.y - groundY),
            },
            screenPx: {
              goalWidthPx: Math.abs(scrInnerR.x - scrInnerL.x),
              goalHeightPx: Math.abs(scrGoalGround.y - scrCb.y),
              crossbarY: scrCb.y,
              playerHeightPx: Math.abs(scrFoot.y - scrHead.y),
              ballDiameterPx: Math.hypot(scrBallR.x - scrBallL.x, scrBallR.y - scrBallL.y),
              goalHeightOverPlayerPxRatio: Math.abs(scrGoalGround.y - scrCb.y) / Math.max(1, Math.abs(scrFoot.y - scrHead.y)),
              ballDiameterOverPlayerHeightRatio: Math.hypot(scrBallR.x - scrBallL.x, scrBallR.y - scrBallL.y) / Math.max(1, Math.abs(scrFoot.y - scrHead.y)),
            },
          };
        },
        setLabelsVisible: (visible) => {
          for (const group of actorObjectsRef.current.values()) {
            group.traverse((object) => {
              if ((object as THREE.Sprite).isSprite) object.visible = visible;
            });
          }
        },
        renderNow: () => {
          syncDirectionGizmos(stateRef.current.currentTime);
          controls.update();
          camera.updateMatrixWorld(true);
          renderer.render(scene, camera);
        },
        directionHandles: () => {
          syncDirectionGizmos(stateRef.current.currentTime);
          camera.updateMatrixWorld(true);
          scene.updateMatrixWorld(true);
          const toScreen = (v: THREE.Vector3) => {
            const p = v.clone().project(camera);
            const r = renderer.domElement.getBoundingClientRect();
            return { x: r.left + (p.x * 0.5 + 0.5) * r.width, y: r.top + (-p.y * 0.5 + 0.5) * r.height };
          };
          const fg = facingGizmoRef.current;
          let facing = null;
          if (fg) {
            const c = fg.group.getWorldPosition(new THREE.Vector3());
            const knobLocal = new THREE.Vector3(0, 0.09, 1.58).applyMatrix4(fg.group.matrixWorld);
            const rightBandLocal = new THREE.Vector3(1.2, 0.02, 0).applyMatrix4(fg.group.matrixWorld);
            facing = {
              visible: fg.group.visible,
              centerScreen: toScreen(c),
              knobScreen: toScreen(knobLocal),
              rightBandScreen: toScreen(rightBandLocal),
            };
          }
          const dg = diveGizmoRef.current;
          let dive = null;
          if (dg) {
            dive = {
              visible: dg.group.visible,
              cueId: dg.group.userData.cueId ?? null,
              groundTipScreen: dg.groundTipAnchor ? toScreen(dg.groundTipAnchor.getWorldPosition(new THREE.Vector3())) : null,
              heightTipScreen: dg.heightTipAnchor ? toScreen(dg.heightTipAnchor.getWorldPosition(new THREE.Vector3())) : null,
              effectiveWorldYaw: dg.group.rotation.y,
            };
          }
          const ag = flightArcGizmoRef.current;
          const flightArc = ag ? {
            visible: ag.group.visible,
            segmentIndex: Number(ag.group.userData.segmentIndex ?? 0),
            handleScreen: toScreen(ag.ball.getWorldPosition(new THREE.Vector3())),
          } : null;
          return {
            flightArc,
            facing: facing ? { visible: facing.visible, centerScreen: facing.centerScreen, knobScreen: facing.knobScreen, rightBandScreen: (facing as unknown as { rightBandScreen: unknown }).rightBandScreen } : null,
            dive,
          };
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
      if (offlineReplayRef) offlineReplayRef.current = null;
      if (import.meta.env.DEV && debugWindow.__tacticsDebug) delete debugWindow.__tacticsDebug;
      cancelAnimationFrame(frameId);
            facingGizmo.group.removeFromParent();
      diveGizmo.group.removeFromParent();
      flightArcGizmo.group.removeFromParent();
      disposeTree(flightArcGizmo.group);
      flightArcGizmoRef.current = null;
      facingGizmoRef.current = null;
      diveGizmoRef.current = null;
      syncGizmosRef.current = null;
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
    syncGizmosRef.current?.(currentTime);
  }, [ready, scenario.actors, scenario.actionCues, scenario.mode, currentTime, selectedId, selectedCueId, selectedBallSegmentIndex, tool]);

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
          <div className="absolute right-3 top-3 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => goalScaleCameraRef.current?.()}
              className="inline-flex h-10 items-center rounded-full border border-cream/20 bg-black/30 px-3 text-[12px] font-medium text-cream/90 backdrop-blur transition-colors hover:border-cream/45 hover:bg-black/45"
              aria-label="球门比例视角"
              title="从球门斜前方平视球门、球员与足球的真实尺度"
            >
              球门比例
            </button>
            <button
              type="button"
              onClick={() => resetCameraRef.current?.()}
              className="inline-flex h-10 items-center gap-1.5 rounded-full border border-cream/20 bg-black/30 px-3 text-[12px] font-medium text-cream/90 backdrop-blur transition-colors hover:border-cream/45 hover:bg-black/45"
              aria-label="重置球场视角"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 12a9 9 0 1 0 3-6.7" />
                <path d="M3 4v5h5" />
              </svg>
              重置视角
            </button>
          </div>
          <div className="pointer-events-none absolute bottom-3 left-3 hidden rounded-full border border-cream/15 bg-black/25 px-3 py-1.5 text-[11.5px] text-cream/70 backdrop-blur sm:block">
            拖动旋转 · 双指/滚轮缩放 · 点击球员拖动站位
          </div>
        </>
      )}
    </div>
  );
}


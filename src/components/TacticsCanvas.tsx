import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  actorPointAt,
  clampTacticPoint,
  TACTIC_PITCHES,
  tacticTeamColor,
  type TacticActor,
  type TacticPoint,
  type TacticScenario,
} from '@/lib/tactics';

export type TacticsTool = 'select' | 'add-attack' | 'add-defense' | 'add-ball';

interface TacticsCanvasProps {
  scenario: TacticScenario;
  currentTime: number;
  selectedId: string | null;
  tool: TacticsTool;
  onSelectActor: (id: string | null) => void;
  onMoveActor: (id: string, point: TacticPoint) => void;
  onAddAt: (tool: Exclude<TacticsTool, 'select'>, point: TacticPoint) => void;
}

interface DragState {
  actorId: string;
  pointerId: number;
  offsetX: number;
  offsetZ: number;
}

interface CanvasHandlers {
  onSelectActor: (id: string | null) => void;
  onMoveActor: (id: string, point: TacticPoint) => void;
  onAddAt: (tool: Exclude<TacticsTool, 'select'>, point: TacticPoint) => void;
}

const FIELD_LINE_Y = 0.075;
const PLAYER_Y = 0.09;

function disposeMaterial(material: THREE.Material | THREE.Material[] | undefined) {
  if (!material) return;
  if (Array.isArray(material)) {
    material.forEach(disposeMaterial);
    return;
  }
  const withMap = material as THREE.Material & { map?: THREE.Texture | null };
  if (withMap.map) withMap.map.dispose();
  material.dispose();
}

function disposeTree(root: THREE.Object3D) {
  root.traverse((object) => {
    const renderable = object as THREE.Object3D & {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
    };
    renderable.geometry?.dispose();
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

function addGoal(
  parent: THREE.Group,
  side: -1 | 1,
  pitch: (typeof TACTIC_PITCHES)[keyof typeof TACTIC_PITCHES],
  frameMaterial: THREE.Material,
) {
  const goalLineX = side * (pitch.length / 2);
  const backX = side * (pitch.length / 2 + pitch.goalDepth);
  const halfGoal = pitch.goalWidth / 2;
  const postRadius = Math.max(0.045, pitch.goalWidth * 0.035);
  const frame = new THREE.Group();
  frame.name = 'goal';

  const postGeometry = new THREE.CylinderGeometry(postRadius, postRadius, pitch.goalHeight, 10);
  for (const z of [-halfGoal, halfGoal]) {
    const post = new THREE.Mesh(postGeometry.clone(), frameMaterial);
    post.position.set(goalLineX, pitch.goalHeight / 2, z);
    post.castShadow = true;
    frame.add(post);
    const backPost = new THREE.Mesh(postGeometry.clone(), frameMaterial);
    backPost.position.set(backX, pitch.goalHeight / 2, z);
    backPost.castShadow = true;
    frame.add(backPost);
  }
  postGeometry.dispose();

  const crossbarGeometry = new THREE.CylinderGeometry(postRadius, postRadius, pitch.goalWidth + postRadius * 2, 10);
  const crossbar = new THREE.Mesh(crossbarGeometry, frameMaterial);
  crossbar.rotation.x = Math.PI / 2;
  crossbar.position.set(goalLineX, pitch.goalHeight, 0);
  crossbar.castShadow = true;
  frame.add(crossbar);
  const backBar = new THREE.Mesh(crossbarGeometry.clone(), frameMaterial);
  backBar.rotation.x = Math.PI / 2;
  backBar.position.set(backX, pitch.goalHeight, 0);
  frame.add(backBar);
  crossbarGeometry.dispose();
  const topSideGeometry = new THREE.CylinderGeometry(postRadius * 0.75, postRadius * 0.75, pitch.goalDepth, 8);
  for (const z of [-halfGoal, halfGoal]) {
    const sideBar = new THREE.Mesh(topSideGeometry.clone(), frameMaterial);
    sideBar.rotation.z = Math.PI / 2;
    sideBar.position.set((goalLineX + backX) / 2, pitch.goalHeight, z);
    frame.add(sideBar);
  }
  topSideGeometry.dispose();

  const netMaterial = new THREE.MeshBasicMaterial({
    color: '#F7F4EA',
    transparent: true,
    opacity: 0.1,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const backNet = new THREE.Mesh(new THREE.PlaneGeometry(pitch.goalWidth, pitch.goalHeight), netMaterial);
  backNet.rotation.y = Math.PI / 2;
  backNet.position.set(backX, pitch.goalHeight / 2, 0);
  frame.add(backNet);
  const topNet = new THREE.Mesh(new THREE.PlaneGeometry(pitch.goalDepth, pitch.goalWidth), netMaterial);
  topNet.rotation.z = Math.PI / 2;
  topNet.rotation.y = Math.PI / 2;
  topNet.position.set((goalLineX + backX) / 2, pitch.goalHeight, 0);
  frame.add(topNet);
  for (const z of [-halfGoal, halfGoal]) {
    const sideNet = new THREE.Mesh(new THREE.PlaneGeometry(pitch.goalDepth, pitch.goalHeight), netMaterial);
    sideNet.position.set((goalLineX + backX) / 2, pitch.goalHeight / 2, z);
    frame.add(sideNet);
  }
  parent.add(frame);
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
  const thickness = isFutsal ? 0.075 : 0.2;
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
    color: '#F7F4EA',
    roughness: 0.34,
    metalness: 0.12,
  });
  addGoal(group, -1, pitch, goalFrameMaterial);
  addGoal(group, 1, pitch, goalFrameMaterial);

  return group;
}

function drawFootballTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = '#F6F2E5';
    context.fillRect(0, 0, 256, 256);
    context.fillStyle = '#14231C';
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
    };
    drawPentagon(128, 48, 27, -Math.PI / 2);
    drawPentagon(47, 132, 25, 0.2);
    drawPentagon(207, 132, 25, Math.PI);
    drawPentagon(128, 208, 27, Math.PI / 2);
    drawPentagon(128, 128, 31, 0.1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function drawNumberTexture(number: number, color: string): THREE.CanvasTexture {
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
    context.lineWidth = 6;
    context.strokeStyle = 'rgba(255,255,255,0.92)';
    context.stroke();
    context.fillStyle = '#081C15';
    context.font = '700 66px "Barlow Condensed", "Arial Narrow", Arial, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(String(number), 64, 69);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createPlayerToken(actor: TacticActor, scale: number, accent: string): THREE.Group {
  const group = new THREE.Group();
  group.userData.actorId = actor.id;
  const teamColor = tacticTeamColor(actor.team);
  const baseMaterial = new THREE.MeshStandardMaterial({
    color: teamColor,
    roughness: 0.42,
    metalness: 0.12,
  });
  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: teamColor,
    roughness: 0.5,
    metalness: 0.08,
  });
  const skinMaterial = new THREE.MeshStandardMaterial({ color: '#F4D9BF', roughness: 0.62 });

  const base = new THREE.Mesh(new THREE.CylinderGeometry(scale, scale * 1.08, scale * 0.26, 32), baseMaterial);
  base.position.y = scale * 0.22;
  base.castShadow = true;
  base.receiveShadow = true;
  group.add(base);

  const body = new THREE.Mesh(new THREE.CylinderGeometry(scale * 0.44, scale * 0.76, scale * 1.14, 24), bodyMaterial);
  body.position.y = scale * 0.9;
  body.castShadow = true;
  group.add(body);

  const shoulder = new THREE.Mesh(new THREE.SphereGeometry(scale * 0.48, 20, 12), bodyMaterial);
  shoulder.position.y = scale * 1.43;
  shoulder.scale.y = 0.55;
  shoulder.castShadow = true;
  group.add(shoulder);

  const head = new THREE.Mesh(new THREE.SphereGeometry(scale * 0.34, 20, 14), skinMaterial);
  head.position.y = scale * 1.85;
  head.castShadow = true;
  group.add(head);

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(scale * 1.12, scale * 1.34, 48),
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

  const labelMaterial = new THREE.SpriteMaterial({
    map: drawNumberTexture(actor.number, teamColor),
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const label = new THREE.Sprite(labelMaterial);
  label.scale.set(scale * 1.05, scale * 1.05, 1);
  label.position.y = scale * 2.62;
  label.renderOrder = 8;
  group.add(label);
  return group;
}

function createBallToken(actor: TacticActor, scale: number, accent: string): THREE.Group {
  const group = new THREE.Group();
  group.userData.actorId = actor.id;
  const radius = scale * 0.48;
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(radius, 32, 20),
    new THREE.MeshStandardMaterial({
      map: drawFootballTexture(),
      roughness: 0.62,
      metalness: 0.02,
    }),
  );
  ball.position.y = radius;
  ball.castShadow = true;
  group.add(ball);

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(radius * 1.35, radius * 1.65, 40),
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
    group.position.set(point.x, PLAYER_Y, point.y);
  }
}

function syncPathLines(group: THREE.Group, actors: TacticActor[], selectedId: string | null, mode: TacticScenario['mode']) {
  disposeTree(group);
  const pitch = TACTIC_PITCHES[mode];
  const scale = pitch.tokenScale;
  for (const actor of actors) {
    if (actor.waypoints.length < 2) continue;
    const color = tacticTeamColor(actor.team);
    const selected = actor.id === selectedId;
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
    const markerGeometry = new THREE.SphereGeometry(selected ? scale * 0.17 : scale * 0.12, 12, 8);
    const markerMaterial = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: selected ? 0.95 : 0.62 });
    for (const waypoint of actor.waypoints) {
      const marker = new THREE.Mesh(markerGeometry, markerMaterial);
      marker.position.set(waypoint.x, 0.15, waypoint.y);
      marker.renderOrder = 3;
      group.add(marker);
    }
  }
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
  controls.minDistance = Math.max(12, pitch.length * 0.35);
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
  onAddAt,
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
  const resetCameraRef = useRef<(() => void) | null>(null);
  const draggingRef = useRef<DragState | null>(null);
  const dragPointRef = useRef<TacticPoint | null>(null);
  const handlersRef = useRef<CanvasHandlers>({ onSelectActor, onMoveActor, onAddAt });
  const stateRef = useRef({ scenario, currentTime, selectedId, tool });
  const [ready, setReady] = useState(false);
  const [sceneError, setSceneError] = useState<string | null>(null);

  handlersRef.current = { onSelectActor, onMoveActor, onAddAt };
  stateRef.current = { scenario, currentTime, selectedId, tool };

  const actorSignature = useMemo(
    () =>
      `${scenario.mode}|${scenario.actors
        .map((actor) => `${actor.id}:${actor.kind}:${actor.team}:${actor.number}`)
        .join('|')}`,
    [scenario.mode, scenario.actors],
  );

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
    const pickActor = (): string | null => {
      const groups = Array.from(actorObjectsRef.current.values());
      if (groups.length === 0) return null;
      const hits = raycaster.intersectObjects(groups, true);
      for (const hit of hits) {
        let object: THREE.Object3D | null = hit.object;
        while (object) {
          if (typeof object.userData.actorId === 'string') return object.userData.actorId;
          object = object.parent;
        }
      }
      return null;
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
      const actorId = pickActor();
      if (!actorId) {
        handlersRef.current.onSelectActor(null);
        return;
      }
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
        const group = actorObjectsRef.current.get(drag.actorId);
        if (group) group.position.set(next.x, PLAYER_Y, next.y);
        return;
      }
      if (event.pointerType !== 'mouse') return;
      renderer.domElement.style.cursor =
        stateRef.current.tool === 'select' ? (pickActor() ? 'grab' : 'default') : 'crosshair';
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
      if (point) handlersRef.current.onMoveActor(drag.actorId, point);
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
      renderer.render(scene, camera);
    };
    render();
    setReady(true);

    return () => {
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
      const group =
        actor.kind === 'ball'
          ? createBallToken(actor, scale, accent)
          : createPlayerToken(actor, scale, accent);
      actorsGroup.add(group);
      actorObjectsRef.current.set(actor.id, group);
    }
    syncActorPositions(scenario.actors, actorObjectsRef.current, currentTime, draggingRef.current?.actorId ?? null);
    for (const [id, group] of actorObjectsRef.current) {
      const ring = group.userData.selectionRing as THREE.Object3D | undefined;
      if (ring) ring.visible = id === selectedId;
    }
  }, [ready, actorSignature, scenario.mode]);

  useEffect(() => {
    if (!ready) return;
    syncActorPositions(
      scenario.actors,
      actorObjectsRef.current,
      currentTime,
      draggingRef.current?.actorId ?? null,
    );
  }, [ready, scenario.actors, currentTime]);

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
    syncPathLines(pathsGroup, scenario.actors, selectedId, scenario.mode);
  }, [ready, scenario.actors, selectedId, scenario.mode]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.style.cursor = tool === 'select' ? 'default' : 'crosshair';
  }, [tool]);

  return (
    <div className="relative h-full w-full overflow-hidden rounded-[18px]" style={{ background: 'radial-gradient(circle at 50% 22%, var(--theme-primary) 0%, var(--theme-primary-deep) 74%)' }}>
      <div ref={hostRef} className="h-full w-full" role="img" aria-label="可交互的 3D 足球战术沙盘：拖拽棋子调整站位，旋转或缩放球场查看空间关系" />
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
            拖动旋转 · 双指/滚轮缩放 · 点击棋子拖动站位
          </div>
        </>
      )}
    </div>
  );
}


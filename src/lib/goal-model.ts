import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TacticPitch } from './tactics';

export const GOAL_GROUND_Y = 0.02;
const NET_TILE_CELLS = 4;

export interface GoalSpecification {
  mode: TacticPitch['mode'];
  goalLineOffsetX: number;
  insideWidth: number;
  clearHeight: number;
  postWidth: number;
  postDepth: number;
  crossbarWidth: number;
  crossbarDepth: number;
  /** 自横梁背面起算的顶部球网纵深。 */
  netTopDepthFromCrossbarBack: number;
  /** 自球门线起算的底部球网纵深。 */
  netBottomDepth: number;
  meshCellSize: number;
  frameColor: string;
}

export function goalSpecification(pitch: TacticPitch): GoalSpecification {
  return {
    mode: pitch.mode,
    goalLineOffsetX: 0,
    insideWidth: pitch.goalWidth,
    clearHeight: pitch.goalHeight,
    postWidth: pitch.goalPostSize,
    postDepth: pitch.goalPostSize,
    crossbarWidth: pitch.goalPostSize,
    crossbarDepth: pitch.goalPostSize,
    netTopDepthFromCrossbarBack: pitch.goalNetTopDepth,
    netBottomDepth: pitch.goalDepth,
    meshCellSize: pitch.goalNetCellSize,
    frameColor: '#FFFFFF',
  };
}

let sharedNetTexture: THREE.CanvasTexture | null = null;

function getNetTexture(): THREE.CanvasTexture {
  if (sharedNetTexture) return sharedNetTexture;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  if (context) {
    context.clearRect(0, 0, 128, 128);
    context.strokeStyle = 'rgba(248, 250, 246, 0.96)';
    context.lineWidth = 3.4;
    for (let index = 0; index < NET_TILE_CELLS; index += 1) {
      const pos = (128 * index) / NET_TILE_CELLS;
      context.beginPath();
      context.moveTo(pos, 0);
      context.lineTo(pos, 128);
      context.stroke();
      context.beginPath();
      context.moveTo(0, pos);
      context.lineTo(128, pos);
      context.stroke();
    }
    // 补强纹理边缘节点，使 RepeatWrapping 拼接处连续。
    context.fillStyle = 'rgba(255, 255, 255, 0.98)';
    for (let i = 0; i < NET_TILE_CELLS; i += 1) {
      for (let j = 0; j < NET_TILE_CELLS; j += 1) {
        context.beginPath();
        context.arc((128 * i) / NET_TILE_CELLS, (128 * j) / NET_TILE_CELLS, 2.2, 0, Math.PI * 2);
        context.fill();
      }
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  sharedNetTexture = texture;
  return texture;
}

export function createGoalNetMaterial(): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({
    map: getNetTexture(),
    transparent: true,
    opacity: 0.86,
    alphaTest: 0.035,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  material.userData.keepTextures = true;
  return material;
}

function nonIndexed(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const result = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  geometry.dispose();
  for (const name of Object.keys(result.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') result.deleteAttribute(name);
  }
  if (!result.getAttribute('normal')) result.computeVertexNormals();
  if (!result.getAttribute('uv')) {
    result.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(result.getAttribute('position').count * 2), 2));
  }
  return result;
}

function roundedBoxAt(
  width: number,
  height: number,
  depth: number,
  center: THREE.Vector3,
  radius: number,
): THREE.BufferGeometry {
  const geometry = new RoundedBoxGeometry(width, height, depth, 2, Math.max(0.004, radius));
  geometry.translate(center.x, center.y, center.z);
  return nonIndexed(geometry);
}

function tubeBetween(a: THREE.Vector3, b: THREE.Vector3, radius: number, segments = 10): THREE.BufferGeometry {
  const direction = new THREE.Vector3().subVectors(b, a);
  const length = direction.length();
  const geometry = new THREE.CylinderGeometry(radius, radius, length, segments, 1, false);
  const quaternion = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    direction.clone().normalize(),
  );
  const matrix = new THREE.Matrix4().compose(
    new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5),
    quaternion,
    new THREE.Vector3(1, 1, 1),
  );
  geometry.applyMatrix4(matrix);
  return nonIndexed(geometry);
}

interface ParamQuadOptions {
  cols: number;
  rows: number;
  point: (u: number, v: number) => THREE.Vector3;
  uv: (u: number, v: number) => [number, number];
}

function paramQuad({ cols, rows, point, uv }: ParamQuadOptions): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let row = 0; row <= rows; row += 1) {
    const v = row / rows;
    for (let col = 0; col <= cols; col += 1) {
      const u = col / cols;
      const p = point(u, v);
      positions.push(p.x, p.y, p.z);
      uvs.push(...uv(u, v));
    }
  }
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const a = row * (cols + 1) + col;
      const b = a + 1;
      const c = a + (cols + 1);
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function buildGoalNetGeometry(pitch: TacticPitch): THREE.BufferGeometry {
  const halfNetZ = pitch.goalWidth / 2 + pitch.goalPostSize * 0.52;
  const xFront = pitch.goalPostSize * 0.52;
  const xRoofBack = xFront + pitch.goalNetTopDepth;
  const xBottomBack = pitch.goalDepth;
  const yTopFront = pitch.goalHeight + pitch.goalPostSize * 0.56;
  const yRoofBack = pitch.goalHeight + pitch.goalPostSize * 0.42;
  const yBottom = 0.035;
  const tileMeters = pitch.goalNetCellSize * NET_TILE_CELLS;
  const roofSag = Math.min(0.065, pitch.goalNetTopDepth * 0.08);
  const backBow = Math.min(0.075, pitch.goalDepth * 0.05);
  const sideSpan = xBottomBack - xFront;

  const roof = paramQuad({
    cols: 24,
    rows: 8,
    point: (u, v) => {
      const sag = roofSag * Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
      return new THREE.Vector3(
        THREE.MathUtils.lerp(xFront, xRoofBack, u),
        THREE.MathUtils.lerp(yTopFront, yRoofBack, u) - sag,
        THREE.MathUtils.lerp(-halfNetZ, halfNetZ, v),
      );
    },
    uv: (u, v) => [((xRoofBack - xFront) * u) / tileMeters, (2 * halfNetZ * v) / tileMeters],
  });

  const back = paramQuad({
    cols: 24,
    rows: 16,
    point: (u, v) => {
      const bow = backBow * Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
      return new THREE.Vector3(
        THREE.MathUtils.lerp(xRoofBack, xBottomBack, v) + bow,
        THREE.MathUtils.lerp(yRoofBack, yBottom, v),
        THREE.MathUtils.lerp(-halfNetZ, halfNetZ, u),
      );
    },
    uv: (u, v) => [
      (2 * halfNetZ * u) / tileMeters,
      (Math.hypot(yRoofBack - yBottom, xBottomBack - xRoofBack) * v) / tileMeters,
    ],
  });

  // 双线性四边形精确覆盖侧面：上缘接顶部网、后缘接下斜背网，不产生重叠或开口。
  const sideBilinear = (sign: number) => (u: number, v: number) => {
    const p00x = xFront;
    const p10x = xBottomBack;
    const p01x = xFront;
    const p11x = xRoofBack;
    const x = (1 - u) * (1 - v) * p00x + u * (1 - v) * p10x + (1 - u) * v * p01x + u * v * p11x;
    const y = (1 - u) * (1 - v) * yBottom + u * (1 - v) * yBottom + (1 - u) * v * yTopFront + u * v * yRoofBack;
    const bow = sign * backBow * 0.5 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
    return new THREE.Vector3(x, y, sign * (halfNetZ + bow));
  };

  const sideLeft = paramQuad({
    cols: 10,
    rows: 14,
    point: sideBilinear(-1),
    uv: (u, v) => [(sideSpan * u) / tileMeters, (pitch.goalHeight * v) / tileMeters],
  });
  const sideRight = paramQuad({
    cols: 10,
    rows: 14,
    point: sideBilinear(1),
    uv: (u, v) => [(sideSpan * u) / tileMeters, (pitch.goalHeight * v) / tileMeters],
  });
  // 避免未使用的辅助闭包被保留。
  const groundNet = paramQuad({
    cols: 24,
    rows: 6,
    point: (u, v) =>
      new THREE.Vector3(
        THREE.MathUtils.lerp(xFront, xBottomBack, v),
        yBottom,
        THREE.MathUtils.lerp(-halfNetZ, halfNetZ, u),
      ),
    uv: (u, v) => [(2 * halfNetZ * u) / tileMeters, (sideSpan * v) / tileMeters],
  });

  const merged = mergeGeometries([roof, back, sideLeft, sideRight, groundNet], false);
  roof.dispose();
  back.dispose();
  sideLeft.dispose();
  sideRight.dispose();
  groundNet.dispose();
  if (!merged) throw new Error('球门球网几何合并失败');
  merged.computeBoundingSphere();
  return merged;
}

/**
 * 构建真实球门（局部坐标 +X 指向球门后方，门线位于局部 x=0）。
 * 门柱内缘净距 goalWidth、横梁下沿净高 goalHeight；后支撑采用落地底框、后倾支撑柱与稳定配重，非简单方框。
 */
export function createGoal(
  parent: THREE.Group,
  side: -1 | 1,
  pitch: TacticPitch,
  materials: {
    frame: THREE.Material;
    support: THREE.Material;
    counterweight: THREE.Material;
    net: THREE.Material;
  },
): THREE.Group {
  const spec = goalSpecification(pitch);
  const post = spec.postWidth;
  const halfPostCenterZ = spec.insideWidth / 2 + post / 2;
  const outerZ = halfPostCenterZ + post * 0.42;
  const crossbarCenterY = spec.clearHeight + post / 2;
  const crossbarLength = spec.insideWidth + 2 * post;

  const goal = new THREE.Group();
  goal.name = 'goal';
  goal.position.set(side * (pitch.length / 2), GOAL_GROUND_Y, 0);
  goal.rotation.y = side === 1 ? 0 : Math.PI;
  goal.userData.goalSpec = spec;

  // 1. 白色前框：圆角矩形截面门柱 + 横梁，内侧净距与净高严格符合赛制。
  const frontParts = [
    roundedBoxAt(post, spec.clearHeight + post, post, new THREE.Vector3(0, (spec.clearHeight + post) / 2, -halfPostCenterZ), post * 0.12),
    roundedBoxAt(post, spec.clearHeight + post, post, new THREE.Vector3(0, (spec.clearHeight + post) / 2, halfPostCenterZ), post * 0.12),
    roundedBoxAt(post, post, crossbarLength, new THREE.Vector3(0, crossbarCenterY, 0), post * 0.12),
  ];
  const frontGeometry = mergeGeometries(frontParts, false);
  frontParts.forEach((geometry) => geometry.dispose());
  const frontMesh = new THREE.Mesh(frontGeometry!, materials.frame);
  frontMesh.name = 'goal-front-frame';
  frontMesh.castShadow = true;
  frontMesh.receiveShadow = true;
  goal.add(frontMesh);

  // 2. 后支撑结构：落地侧底框 + 顶部浅纵梁 + 后斜立柱 + 后底横梁，所有杆件均在门线后方。
  const railThickness = Math.max(0.038, post * 0.48);
  const stanchionRadius = Math.max(0.028, post * 0.3);
  const xFront = post * 0.52;
  const xRoofBack = xFront + spec.netTopDepthFromCrossbarBack;
  const xBottomBack = spec.netBottomDepth;
  const yRoofSupport = crossbarCenterY + post * 0.28;
  const supportParts: THREE.BufferGeometry[] = [];
  const jointPoints: THREE.Vector3[] = [];

  for (const sign of [-1, 1]) {
    const zRail = sign * outerZ;
    const zTop = sign * (spec.insideWidth / 2 + post * 0.52);
    // 地面侧底梁（略微抬高避免与球线共面闪烁）。
    supportParts.push(
      tubeBetween(
        new THREE.Vector3(post * 0.4, railThickness * 0.7, zRail),
        new THREE.Vector3(xBottomBack + railThickness * 0.4, railThickness * 0.7, zRail),
        railThickness * 0.62,
        8,
      ),
    );
    // 顶部支撑梁连接横梁背部与顶部后节点。
    supportParts.push(
      tubeBetween(
        new THREE.Vector3(post * 0.42, yRoofSupport, zTop),
        new THREE.Vector3(xRoofBack, yRoofSupport - 0.02, zTop),
        stanchionRadius * 0.86,
        10,
      ),
    );
    // 后斜立柱从顶部后节点斜向落地后角，形成真实球门后轮廓。
    supportParts.push(
      tubeBetween(
        new THREE.Vector3(xRoofBack, yRoofSupport - 0.02, zTop),
        new THREE.Vector3(xBottomBack, railThickness * 0.9, zRail),
        stanchionRadius,
        10,
      ),
    );
    jointPoints.push(
      new THREE.Vector3(xRoofBack, yRoofSupport - 0.02, zTop),
      new THREE.Vector3(xBottomBack, railThickness * 0.9, zRail),
    );
  }
  // 后落地横梁与顶部后横梁（支撑顶网）。
  supportParts.push(
    tubeBetween(
      new THREE.Vector3(xBottomBack, railThickness * 0.85, -outerZ),
      new THREE.Vector3(xBottomBack, railThickness * 0.85, outerZ),
      railThickness * 0.7,
      10,
    ),
  );
  supportParts.push(
    tubeBetween(
      new THREE.Vector3(xRoofBack, yRoofSupport - 0.02, -outerZ),
      new THREE.Vector3(xRoofBack, yRoofSupport - 0.02, outerZ),
      stanchionRadius * 0.85,
      10,
    ),
  );

  for (const point of jointPoints) {
    const joint = new THREE.SphereGeometry(stanchionRadius * 1.12, 8, 6);
    joint.translate(point.x, point.y, point.z);
    supportParts.push(nonIndexed(joint));
  }

  const supportGeometry = mergeGeometries(supportParts, false);
  supportParts.forEach((geometry) => geometry.dispose());
  const supportMesh = new THREE.Mesh(supportGeometry!, materials.support);
  supportMesh.name = 'goal-rear-support';
  supportMesh.castShadow = true;
  supportMesh.receiveShadow = true;
  goal.add(supportMesh);

  // 3. 稳定/配重底座（沿球门后方连续配重梁，防止倾倒；五人制 Law 1.10 特别强调稳定系统），位于球门后方地面。
  const counterweightParts = [
    roundedBoxAt(
      railThickness * 1.9,
      railThickness * 1.85,
      crossbarLength,
      new THREE.Vector3(xBottomBack + railThickness * 0.75, railThickness * 1.05, 0),
      railThickness * 0.32,
    ),
  ];
  const counterweightGeometry = mergeGeometries(counterweightParts, false);
  counterweightParts.forEach((geometry) => geometry.dispose());
  const counterweightMesh = new THREE.Mesh(counterweightGeometry!, materials.counterweight);
  counterweightMesh.name = 'goal-stabilizer';
  counterweightMesh.castShadow = true;
  counterweightMesh.receiveShadow = true;
  goal.add(counterweightMesh);

  // 4. 连续网格球网：屋顶 + 背网 + 两侧网 + 地面贴网合并为单一几何体，控制绘制调用。
  const netMesh = new THREE.Mesh(buildGoalNetGeometry(pitch), materials.net);
  netMesh.name = 'goal-net';
  netMesh.renderOrder = 2;
  goal.add(netMesh);

  parent.add(goal);
  return goal;
}

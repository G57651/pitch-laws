import type { LawMode } from './types';

export const TACTIC_SCHEMA_VERSION = 1 as const;
export const TACTIC_DRAFT_STORAGE_KEY = 'pitchlaws:tactics:draft-v1';

export const TACTIC_LIMITS = {
  maxActors: 32,
  maxWaypointsPerActor: 40,
  maxActionCues: 40,
  minActionDuration: 0.6,
  maxActionDuration: 20,
  maxBallHeight: 45,
  minDuration: 2,
  maxDuration: 60,
  maxTitleLength: 80,
  maxNoteLength: 300,
  maxCloudDataLength: 200_000,
} as const;

export type TacticTeam = 'attack' | 'defense' | 'ball';
export type TacticActorKind = 'player' | 'ball';
export type TacticActionKind = 'slide-tackle' | 'header-contest' | 'goalkeeper-dive';
export type TacticSlideFoot = 'left' | 'right';
export type TacticDiveSide = 'left' | 'right';
export type TacticDiveHeightLevel = 'high' | 'mid' | 'low';

export interface TacticPoint {
  x: number;
  y: number;
}

export interface TacticWaypoint extends TacticPoint {
  t: number;
  /** 足球可选增量字段：该关键帧处球底离草皮高度（场景米，0 或缺省表示贴地）。 */
  height?: number;
  /** 足球可选增量字段：从本关键帧到下一关键帧为空中飞行段（缺省为地面滚动段）。 */
  flight?: boolean;
  /** 足球可选增量字段：飞行段弧顶处球底离地高度（场景米），仅 flight=true 时存在。 */
  arcHeight?: number;
}

export interface TacticActor {
  id: string;
  kind: TacticActorKind;
  team: TacticTeam;
  number: number;
  waypoints: TacticWaypoint[];
  /** 可选增量字段：旧场景、JSON 与云端数据缺省为非守门员；足球始终为 false。 */
  isGoalkeeper?: boolean;
  /**
   * 可选显式身体朝向（世界偏航角，弧度；0 表示面朝三维 +Z，数值等于 atan2(dx, dz)）。
   * 缺省/undefined 表示跟随移动方向（自动航向）；一旦显式设置，移动轨迹不会覆盖它。
   */
  facing?: number;
}

/**
 * 显式动作片段（Action Cue）：与位置轨迹分离，只描述时间段内做什么表演。
 * 不自动修改根节点轨迹，也不自动判罚犯规、越位、进球或锁死触球后球路。
 */
export interface TacticActionCue {
  id: string;
  kind: TacticActionKind;
  /** 主球员（铲球/扑救执行者，或争顶发起者）；双人争顶时也是默认触球者。 */
  actorId: string;
  /** 仅争顶头球可填：一名对方非守门员场上球员作为第二争顶参与者。 */
  partnerId?: string;
  /** 仅争顶头球：指定哪名参与者是头球触球者（必须是 actorId 或 partnerId，缺省 actorId）。 */
  headerTouchId?: string;
  startTime: number;
  contactTime: number;
  endTime: number;
  /** 铲球变体：左脚铲球或右脚铲球（左/右相对球员面朝方向）。 */
  foot?: TacticSlideFoot;
  /** 扑救侧向：左或右（相对门将面朝方向）。 */
  side?: TacticDiveSide;
  /** 扑救高度：high / mid / low，与 side 组合出左上、左中、左下、右上、右中、右下六类。 */
  heightLevel?: TacticDiveHeightLevel;
  /**
   * 可选扑救目标世界空间水平向量（米，dx 沿三维 X，dz 沿三维 Z，即 TacticPoint.y 方向）。
   * 与身体朝向彼此解耦；存在时扑救侧向、目标方向与模型偏航由它解析，side 仅作派生/兼容回退。
   */
  diveTarget?: { dx: number; dz: number };
}

export interface TacticScenario {
  schemaVersion: typeof TACTIC_SCHEMA_VERSION;
  id?: string;
  title: string;
  note: string;
  mode: LawMode;
  duration: number;
  actors: TacticActor[];
  actionCues?: TacticActionCue[];
  updatedAt?: string;
}

export interface StoredTacticScenario extends TacticScenario {
  id: string;
  createdAt: string;
  updatedAt: string;
}

export interface TacticPitch {
  mode: LawMode;
  label: string;
  length: number;
  width: number;
  goalWidth: number;
  goalHeight: number;
  /** 球网底部纵深（自球门线向后），米。 */
  goalDepth: number;
  /** 门柱与横梁统一宽度/深度，米。 */
  goalPostSize: number;
  /** 自横梁背面起算的安装后球网顶部纵深，米。 */
  goalNetTopDepth: number;
  /** 球网网格节点间距（米），参考 FIFA 球门测试手册上限。 */
  goalNetCellSize: number;
  ballCircumferenceMinCm: number;
  ballCircumferenceMaxCm: number;
  ballOfficialRadiusM: number;
  /** 真实物理球半径（与官方名义半径一致），渲染与滚动计算均使用该值以保证贴地无滑移与真实比例。 */
  ballVisualRadius: number;
  centerCircle: number;
  cornerArc: number;
  penaltyAreaDepth: number;
  penaltyAreaWidth: number;
  goalAreaDepth: number;
  goalAreaWidth: number;
  penaltySpot: number;
  teamPlayers: number;
  tokenScale: number;
}

const REFERENCE_11_BALL_RADIUS_M = 0.69 / (2 * Math.PI);

function ballVisualRadius(officialRadius: number, _tokenScale: number): number {
  // 真实物理球半径（等于官方名义半径，十一人制约 0.1098m、五人制约 0.1003m），渲染与滚动一致。
  // 可读性只通过地面细环、选中环与轨迹线覆盖层提供，绝不改变模型物理尺寸。
  void _tokenScale;
  return officialRadius;
}

export const TACTIC_PITCHES: Record<LawMode, TacticPitch> = {
  '11': {
    mode: '11',
    label: '十一人制',
    length: 105,
    width: 68,
    goalWidth: 7.32,
    goalHeight: 2.44,
    goalDepth: 1.5,
    goalPostSize: 0.12,
    goalNetTopDepth: 0.8,
    goalNetCellSize: 0.12,
    ballCircumferenceMinCm: 68,
    ballCircumferenceMaxCm: 70,
    ballOfficialRadiusM: REFERENCE_11_BALL_RADIUS_M,
    ballVisualRadius: ballVisualRadius(REFERENCE_11_BALL_RADIUS_M, 2.3),
    centerCircle: 9.15,
    cornerArc: 1,
    penaltyAreaDepth: 16.5,
    penaltyAreaWidth: 40.32,
    goalAreaDepth: 5.5,
    goalAreaWidth: 18.32,
    penaltySpot: 11,
    teamPlayers: 11,
    tokenScale: 2.3,
  },
  futsal: {
    mode: 'futsal',
    label: '五人制',
    length: 40,
    width: 20,
    goalWidth: 3,
    goalHeight: 2,
    goalDepth: 1,
    goalPostSize: 0.08,
    goalNetTopDepth: 0.8,
    goalNetCellSize: 0.09,
    ballCircumferenceMinCm: 62,
    ballCircumferenceMaxCm: 64,
    ballOfficialRadiusM: 0.63 / (2 * Math.PI),
    ballVisualRadius: ballVisualRadius(0.63 / (2 * Math.PI), 1),
    centerCircle: 3,
    cornerArc: 0.25,
    penaltyAreaDepth: 6,
    penaltyAreaWidth: 6,
    goalAreaDepth: 0,
    goalAreaWidth: 0,
    penaltySpot: 6,
    teamPlayers: 5,
    tokenScale: 1,
  },
};

const TEAM_COLORS: Record<TacticTeam, string> = {
  attack: '#F2C230',
  defense: '#E2574C',
  ball: '#F7F4EA',
};

const ID_RE = /^[a-zA-Z0-9_-]{6,64}$/;

export function tacticTeamColor(team: TacticTeam): string {
  return TEAM_COLORS[team];
}

export function tacticTeamLabel(team: TacticTeam): string {
  if (team === 'attack') return '进攻';
  if (team === 'defense') return '防守';
  return '足球';
}

export function createTacticId(prefix = 'tac'): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${random}`;
}

export function pitchBounds(mode: LawMode): { minX: number; maxX: number; minY: number; maxY: number } {
  const pitch = TACTIC_PITCHES[mode];
  const marginX = Math.min(pitch.length * 0.012, 0.8);
  const marginY = Math.min(pitch.width * 0.012, 0.8);
  return {
    minX: -pitch.length / 2 + marginX,
    maxX: pitch.length / 2 - marginX,
    minY: -pitch.width / 2 + marginY,
    maxY: pitch.width / 2 - marginY,
  };
}

export function clampTacticPoint(point: TacticPoint, mode: LawMode): TacticPoint {
  const bounds = pitchBounds(mode);
  return {
    x: Math.min(bounds.maxX, Math.max(bounds.minX, point.x)),
    y: Math.min(bounds.maxY, Math.max(bounds.minY, point.y)),
  };
}

export function clampTacticTime(value: number, duration: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(duration, Math.max(0, value));
}

export function sortWaypoints(waypoints: TacticWaypoint[]): TacticWaypoint[] {
  return [...waypoints].sort((a, b) => a.t - b.t);
}

function dedupeWaypoints(waypoints: TacticWaypoint[]): TacticWaypoint[] {
  const result: TacticWaypoint[] = [];
  for (const waypoint of sortWaypoints(waypoints)) {
    const duplicateIndex = result.findIndex((item) => Math.abs(item.t - waypoint.t) <= WAYPOINT_TIME_TOLERANCE);
    if (duplicateIndex >= 0) result[duplicateIndex] = waypoint;
    else result.push(waypoint);
  }
  return result;
}

export function actorPointAt(actor: TacticActor, time: number): TacticPoint | null {
  if (actor.waypoints.length === 0) return null;
  if (actor.waypoints.length === 1) return { x: actor.waypoints[0].x, y: actor.waypoints[0].y };
  if (time <= actor.waypoints[0].t) return { x: actor.waypoints[0].x, y: actor.waypoints[0].y };
  const last = actor.waypoints[actor.waypoints.length - 1];
  if (time >= last.t) return { x: last.x, y: last.y };
  for (let index = 0; index < actor.waypoints.length - 1; index += 1) {
    const from = actor.waypoints[index];
    const to = actor.waypoints[index + 1];
    if (time >= from.t && time <= to.t) {
      const span = to.t - from.t;
      if (span <= 0.0001) return { x: to.x, y: to.y };
      const ratio = (time - from.t) / span;
      return {
        x: from.x + (to.x - from.x) * ratio,
        y: from.y + (to.y - from.y) * ratio,
      };
    }
  }
  return { x: last.x, y: last.y };
}

const WAYPOINT_TIME_TOLERANCE = 0.06;

export function upsertWaypoint(
  actor: TacticActor,
  time: number,
  point: TacticPoint,
  mode: LawMode,
  duration: number,
): TacticActor {
  const t = Number(clampTacticTime(time, duration).toFixed(2));
  const clamped = clampTacticPoint(point, mode);
  const existing = actor.waypoints.find((item) => Math.abs(item.t - t) <= WAYPOINT_TIME_TOLERANCE);
  const waypoints = actor.waypoints.filter((item) => Math.abs(item.t - t) > WAYPOINT_TIME_TOLERANCE);
  waypoints.push({
    ...(existing ?? {}),
    t,
    x: clamped.x,
    y: clamped.y,
  });
  const sliced = sortWaypoints(waypoints).slice(-TACTIC_LIMITS.maxWaypointsPerActor);
  return {
    ...actor,
    waypoints: actor.kind === 'ball' ? sanitizeBallWaypoints(sliced, mode) : sliced,
  };
}

export function removeWaypoint(actor: TacticActor, time: number, mode: LawMode = '11'): TacticActor {
  if (actor.waypoints.length <= 1) return actor;
  const remaining = actor.waypoints.filter((item) => Math.abs(item.t - time) > WAYPOINT_TIME_TOLERANCE);
  return {
    ...actor,
    waypoints: actor.kind === 'ball' ? sanitizeBallWaypoints(remaining, mode) : sortWaypoints(remaining),
  };
}

export function moveWaypoint(
  actor: TacticActor,
  time: number,
  point: TacticPoint,
  mode: LawMode,
): TacticActor {
  const index = actor.waypoints.findIndex((item) => Math.abs(item.t - time) <= WAYPOINT_TIME_TOLERANCE);
  if (index < 0) return actor;
  const clamped = clampTacticPoint(point, mode);
  const waypoints = actor.waypoints.map((waypoint, waypointIndex) =>
    waypointIndex === index ? { ...waypoint, x: clamped.x, y: clamped.y } : waypoint,
  );
  return { ...actor, waypoints: actor.kind === 'ball' ? sanitizeBallWaypoints(waypoints, mode) : waypoints };
}

export function resetActorPath(actor: TacticActor, time: number, duration = 60): TacticActor {
  const point = actorPointAt(actor, time);
  if (!point) return actor;
  return {
    ...actor,
    waypoints: [{ t: clampTacticTime(time, duration), x: point.x, y: point.y }],
  }; // 单关键帧天然无飞行段标记
}

export function updateActorAtTime(
  scenario: TacticScenario,
  actorId: string,
  point: TacticPoint,
  time = 0,
): TacticScenario {
  return {
    ...scenario,
    actors: scenario.actors.map((actor) =>
      actor.id === actorId ? upsertWaypoint(actor, time, point, scenario.mode, scenario.duration) : actor,
    ),
  };
}

export function setScenarioDuration(scenario: TacticScenario, duration: number): TacticScenario {
  const nextDuration = Math.min(
    TACTIC_LIMITS.maxDuration,
    Math.max(TACTIC_LIMITS.minDuration, Math.round(duration * 10) / 10),
  );
  const draft: TacticScenario = {
    ...scenario,
    duration: nextDuration,
    actors: scenario.actors.map((actor) => {
      const wps = dedupeWaypoints(
        actor.waypoints.map((waypoint) => ({ ...waypoint, t: clampTacticTime(waypoint.t, nextDuration) })),
      );
      return { ...actor, waypoints: actor.kind === 'ball' ? sanitizeBallWaypoints(wps, scenario.mode) : wps };
    }),
  };
  const nextCues = sanitizeActionCues(draft, scenario.actionCues ?? [], { strict: false, checkSeparation: false });
  return { ...draft, ...(nextCues.length ? { actionCues: nextCues } : { actionCues: undefined }) };
}

export function nextActorNumber(scenario: TacticScenario, team: 'attack' | 'defense'): number {
  const used = new Set(
    scenario.actors.filter((actor) => actor.team === team).map((actor) => actor.number),
  );
  for (let number = 1; number <= 99; number += 1) {
    if (!used.has(number)) return number;
  }
  return 99;
}

export function addPlayerAt(
  scenario: TacticScenario,
  team: 'attack' | 'defense',
  point: TacticPoint,
  time = 0,
  isGoalkeeper = false,
): { scenario: TacticScenario; actor: TacticActor | null } {
  if (scenario.actors.filter((actor) => actor.kind === 'player').length >= TACTIC_LIMITS.maxActors - 1) {
    return { scenario, actor: null };
  }
  const clamped = clampTacticPoint(point, scenario.mode);
  const usedNumbers = new Set(
    scenario.actors.filter((item) => item.team === team).map((item) => item.number),
  );
  const actor: TacticActor = {
    id: createTacticId('player'),
    kind: 'player',
    team,
    number: isGoalkeeper && !usedNumbers.has(1) ? 1 : nextActorNumber(scenario, team),
    isGoalkeeper,
    waypoints: [{ t: clampTacticTime(time, scenario.duration), x: clamped.x, y: clamped.y }],
  };
  return {
    scenario: { ...scenario, actors: [...scenario.actors, actor] },
    actor,
  };
}

export function setActorGoalkeeper(
  scenario: TacticScenario,
  actorId: string,
  isGoalkeeper: boolean,
): TacticScenario {
  const draft: TacticScenario = {
    ...scenario,
    actors: scenario.actors.map((actor) =>
      actor.id === actorId && actor.kind === 'player'
        ? { ...actor, isGoalkeeper }
        : actor,
    ),
  };
  const nextCues = sanitizeActionCues(draft, scenario.actionCues ?? [], { strict: false, checkSeparation: false });
  return { ...draft, ...(nextCues.length ? { actionCues: nextCues } : { actionCues: undefined }) };
}

export function placeBallAt(
  scenario: TacticScenario,
  point: TacticPoint,
  time = 0,
): { scenario: TacticScenario; actor: TacticActor } {
  const clamped = clampTacticPoint(point, scenario.mode);
  const existing = scenario.actors.find((actor) => actor.kind === 'ball');
  if (existing) {
    const moved = upsertWaypoint(existing, time, clamped, scenario.mode, scenario.duration);
    return {
      scenario: { ...scenario, actors: scenario.actors.map((actor) => (actor.id === existing.id ? moved : actor)) },
      actor: moved,
    };
  }
  const actor: TacticActor = {
    id: createTacticId('ball'),
    kind: 'ball',
    team: 'ball',
    number: 0,
    isGoalkeeper: false,
    waypoints: [{ t: clampTacticTime(time, scenario.duration), x: clamped.x, y: clamped.y }],
  };
  return {
    scenario: { ...scenario, actors: [...scenario.actors, actor] },
    actor,
  };
}

export function removeActor(scenario: TacticScenario, actorId: string): TacticScenario {
  const cues = (scenario.actionCues ?? []).filter(
    (cue) => cue.actorId !== actorId && cue.partnerId !== actorId,
  );
  return {
    ...scenario,
    actors: scenario.actors.filter((actor) => actor.id !== actorId),
    actionCues: cues.length ? cues : undefined,
  };
}

export function rescaleScenario(scenario: TacticScenario, mode: LawMode): TacticScenario {
  if (scenario.mode === mode) return scenario;
  const from = TACTIC_PITCHES[scenario.mode];
  const to = TACTIC_PITCHES[mode];
  const scaleX = to.length / from.length;
  const scaleY = to.width / from.width;
  const actors = scenario.actors.map((actor) => {
    const base: TacticActor = {
      ...actor,
      waypoints: actor.waypoints.map((waypoint) => {
        const point = clampTacticPoint({ x: waypoint.x * scaleX, y: waypoint.y * scaleY }, mode);
        if (actor.kind !== 'ball') return { t: waypoint.t, x: point.x, y: point.y };
        return { ...waypoint, x: point.x, y: point.y };
      }),
    };
    if (Number.isFinite(actor.facing)) {
      const f = actor.facing as number;
      base.facing = Number(normalizeAngleRadians(Math.atan2(Math.sin(f) * scaleX, Math.cos(f) * scaleY)).toFixed(4));
    }
    return base;
  });
  const normalizedActors = actors.map((actor) =>
    actor.kind === 'ball' ? { ...actor, waypoints: sanitizeBallWaypoints(actor.waypoints, mode) } : actor,
  );
  const nextCues = scenario.actionCues?.map((cue) => {
    if (!cue.diveTarget) return cue;
    const dx = cue.diveTarget.dx * scaleX;
    const dz = cue.diveTarget.dz * scaleY;
    return { ...cue, diveTarget: { dx: Number(dx.toFixed(3)), dz: Number(dz.toFixed(3)) } };
  });
  return { ...scenario, mode, actors: normalizedActors, ...(nextCues ? { actionCues: nextCues } : {}) };
}

export function waypointHeight(waypoint: TacticWaypoint | undefined): number {
  if (!waypoint) return 0;
  const h = Number(waypoint.height);
  if (!Number.isFinite(h) || h <= 0) return 0;
  return Math.min(TACTIC_LIMITS.maxBallHeight, h);
}

export function minContestSeparationForMode(mode: LawMode): number {
  return TACTIC_PITCHES[mode].tokenScale * 0.8;
}

/** 把任意弧度角归一到 (-π, π]。 */
export function normalizeAngleRadians(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  const twoPi = Math.PI * 2;
  let a = (angle + Math.PI) % twoPi;
  if (a < 0) a += twoPi;
  a -= Math.PI;
  return a <= -Math.PI ? Math.PI : a;
}

/**
 * 移动航向（纯函数）：按前后 ±0.3s 位移方向计算，拐角平滑过渡；与球员“身体朝向 facing”是不同领域概念。
 */
export function actorMovementHeadingAt(actor: TacticActor, time: number, fallback = 0): number {
  const waypoints = actor.waypoints;
  if (!waypoints.length) return fallback;
  const firstTime = waypoints[0].t;
  const lastTime = waypoints[waypoints.length - 1].t;
  const from = actorPointAt(actor, Math.max(firstTime, time - 0.3));
  const to = actorPointAt(actor, Math.min(lastTime, time + 0.3));
  if (from && to) {
    const dx = to.x - from.x;
    const dz = to.y - from.y;
    if (dx * dx + dz * dz > 1e-6) return Math.atan2(dx, dz);
  }
  for (let index = 0; index < waypoints.length - 1; index += 1) {
    const a = waypoints[index];
    const b = waypoints[index + 1];
    const dx = b.x - a.x;
    const dz = b.y - a.y;
    if (dx * dx + dz * dz > 1e-6) return Math.atan2(dx, dz);
  }
  return fallback;
}

/** 向后兼容别名：移动航向。 */
export { actorMovementHeadingAt as actorHeadingAt };

/** 解析球员在指定时刻的身体朝向：有显式 facing 固定用它（不被轨迹覆盖），否则回退到移动航向。 */
export function actorBodyFacingAt(actor: TacticActor, time: number, fallback = 0): number {
  if (Number.isFinite(actor.facing)) return actor.facing as number;
  return actorMovementHeadingAt(actor, time, fallback);
}

/** 身体朝向相对“跟随移动方向”的标签用：正角度对应左手侧。 */
export function facingRelativeLabel(angleRad: number): string {
  const deg = Math.round((normalizeAngleRadians(angleRad) * 180) / Math.PI);
  if (Math.abs(deg) <= 12) return '正前方';
  if (Math.abs(deg) >= 168) return '正后方（超出自然扑救扇区）';
  if (deg > 0) return deg >= 60 ? '左正侧' : '左前方';
  return deg <= -60 ? '右正侧' : '右前方';
}

export const TACTIC_DIVE_SECTOR_LIMIT_RAD = (100 * Math.PI) / 180;
/** 六向扑救片段原生触球点相对模型面朝方向的水平方位角均值（实测左 83.8°–85.3°，右对称）。 */
export const DIVE_NATURAL_AZIMUTH_RAD = 1.475;
/** 扑救高度对应的物理触球手套中心离地高度参考（米，用于场地高度提示标记，不改骨骼）。 */
export const DIVE_CONTACT_HEIGHT_M = { low: 0.38, mid: 1.09, high: 1.7 } as const;
/** 扑救高度对应的模型水平触球距离参考（物理米，用于把方向箭头画到自然触球半径处）。 */
export const DIVE_NATURAL_REACH_M = { low: 1.2, mid: 1.14, high: 0.83 } as const;

export interface ResolvedDiveDirection {
  bodyFacingRad: number;
  rawRelativeAngleRad: number;
  /** 实际播放使用的相对身体前向角度（收拢在 ±100° 自然扇区内，绝不向背后折腰）。 */
  relativeAngleRad: number;
  /** 实际有效扑救世界方位角（弧度）。 */
  effectiveWorldYawRad: number;
  clamped: boolean;
  side: TacticDiveSide;
  /** 叠加在 visual.rotation.y 上的偏航修正（乘以动作权重 w 后平滑进出），使手套朝目标方向伸出。 */
  yawOffsetRad: number;
}

/**
 * 解析扑救方向（纯函数）：
 * - 有 diveTarget：相对当前身体朝向求方位角；落在 ±100° 自然前向/侧前扇区内直接精确对齐，超出扇区则收拢到同侧边界并标记 clamped；
 * - 无 diveTarget（旧数据）：沿用 cue.side 相对身体朝向解释，yawOffset 为 0。
 */
export function resolveDiveDirection(actor: TacticActor, cue: TacticActionCue): ResolvedDiveDirection {
  const bodyFacingRad = actorBodyFacingAt(actor, cue.contactTime, 0);
  if (cue.diveTarget && Number.isFinite(cue.diveTarget.dx) && Number.isFinite(cue.diveTarget.dz)) {
    const worldYaw = Math.atan2(cue.diveTarget.dx, cue.diveTarget.dz);
    const rawRel = normalizeAngleRadians(worldYaw - bodyFacingRad);
    const rel = Math.max(-TACTIC_DIVE_SECTOR_LIMIT_RAD, Math.min(TACTIC_DIVE_SECTOR_LIMIT_RAD, rawRel));
    const side: TacticDiveSide = rel >= 0 ? 'left' : 'right';
    const naturalAz = side === 'left' ? DIVE_NATURAL_AZIMUTH_RAD : -DIVE_NATURAL_AZIMUTH_RAD;
    return {
      bodyFacingRad,
      rawRelativeAngleRad: rawRel,
      relativeAngleRad: rel,
      effectiveWorldYawRad: normalizeAngleRadians(bodyFacingRad + rel),
      clamped: Math.abs(rawRel) > TACTIC_DIVE_SECTOR_LIMIT_RAD + 1e-4,
      side,
      yawOffsetRad: normalizeAngleRadians(rel - naturalAz),
    };
  }
  const side: TacticDiveSide = cue.side === 'right' ? 'right' : 'left';
  return {
    bodyFacingRad,
    rawRelativeAngleRad: side === 'left' ? Math.PI / 2 : -Math.PI / 2,
    relativeAngleRad: side === 'left' ? Math.PI / 2 : -Math.PI / 2,
    effectiveWorldYawRad: normalizeAngleRadians(bodyFacingRad + (side === 'left' ? DIVE_NATURAL_AZIMUTH_RAD : -DIVE_NATURAL_AZIMUTH_RAD)),
    clamped: false,
    side,
    yawOffsetRad: 0,
  };
}

/** 设置或清除球员显式身体朝向（facingRad 为 null/undefined 时恢复“跟随移动方向”）。纯函数不可变更新。 */
export function setActorFacing(
  scenario: TacticScenario,
  actorId: string,
  facingRad: number | null | undefined,
): TacticScenario {
  const nextActors = scenario.actors.map((actor) => {
    if (actor.id !== actorId || actor.kind !== 'player') return actor;
    const rest = { ...actor };
    delete rest.facing;
    if (facingRad !== null && facingRad !== undefined && Number.isFinite(facingRad)) {
      rest.facing = Number(normalizeAngleRadians(facingRad).toFixed(4));
    }
    return rest;
  });
  return { ...scenario, actors: nextActors };
}

function sanitizeDiveVector(raw: unknown): { dx: number; dz: number } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const dx = Number(obj.dx);
  const dz = Number(obj.dz);
  if (!Number.isFinite(dx) || !Number.isFinite(dz)) return null;
  const len = Math.hypot(dx, dz);
  if (len < 0.05 || len > 30) return null;
  return { dx: Number(dx.toFixed(3)), dz: Number(dz.toFixed(3)) };
}

/**
 * 更新扑救动作的世界目标向量（null 清除 diveTarget 回到相对朝向 side 模式）。
 * 相对当前身体朝向超出 ±100° 自然扇区的拖拽方向会当场收拢到同侧极限并返回 clamped=true，供 UI 即时说明。
 */
export function setActionCueDiveTarget(
  scenario: TacticScenario,
  cueId: string,
  target: { dx: number; dz: number } | null,
  options: { heightLevel?: TacticDiveHeightLevel } = {},
): { scenario: TacticScenario; error: string | null; clamped?: boolean } {
  const cue = (scenario.actionCues ?? []).find((item) => item.id === cueId);
  if (!cue || cue.kind !== 'goalkeeper-dive') return { scenario, error: '未找到对应的扑救动作片段。' };
  const actor = scenario.actors.find((item) => item.id === cue.actorId);
  if (!actor || actor.kind !== 'player') return { scenario, error: '扑救执行球员不存在。' };

  if (target === null) {
    const nextCue = { ...cue };
    delete nextCue.diveTarget;
    const res = upsertActionCue(scenario, nextCue, cueId);
    return { scenario: res.scenario, error: res.error, clamped: false };
  }
  const vec = sanitizeDiveVector(target);
  if (!vec) {
    return { scenario, error: '扑救目标向量 diveTarget 无效：请提供长度在 0.05–30m 之间的有限 dx、dz 向量。' };
  }
  const bodyFacing = actorBodyFacingAt(actor, cue.contactTime, 0);
  const rawRel = normalizeAngleRadians(Math.atan2(vec.dx, vec.dz) - bodyFacing);
  const rel = Math.max(-TACTIC_DIVE_SECTOR_LIMIT_RAD, Math.min(TACTIC_DIVE_SECTOR_LIMIT_RAD, rawRel));
  const clamped = Math.abs(rawRel) > TACTIC_DIVE_SECTOR_LIMIT_RAD + 1e-4;
  const effectiveYaw = bodyFacing + rel;
  const length = Math.max(0.8, Math.min(3.2, Math.hypot(vec.dx, vec.dz)));
  const nextCue: TacticActionCue = {
    ...cue,
    side: rel >= 0 ? 'left' : 'right',
    ...(options.heightLevel ? { heightLevel: options.heightLevel } : {}),
    diveTarget: {
      dx: Number((Math.sin(effectiveYaw) * length).toFixed(3)),
      dz: Number((Math.cos(effectiveYaw) * length).toFixed(3)),
    },
  };
  const res = upsertActionCue(scenario, nextCue, cueId);
  if (res.error) return { scenario, error: res.error };
  return { scenario: res.scenario, error: null, clamped };
}

export function defaultFlightArcHeight(mode: LawMode, from: TacticWaypoint, to: TacticWaypoint): number {
  void mode; // 高度为真实物理米，不随 tokenScale 缩放。
  const h0 = waypointHeight(from);
  const h1 = waypointHeight(to);
  const horizontal = Math.hypot(to.x - from.x, to.y - from.y);
  const lift = Math.max(1.0, horizontal * 0.24);
  const raw = Math.max(h0, h1) + lift;
  return Number(Math.min(TACTIC_LIMITS.maxBallHeight, raw).toFixed(2));
}

/**
 * 足球关键帧序列的领域不变量清洗（纯函数，不改动入参对象）：
 * 1. 末关键帧不存在下一关键帧，绝不允许保留 flight/arcHeight；
 * 2. 地面滚动段 = 显式非飞行且两端球底离地高度均为 0；任一端高度 >0 时自动转为带默认弧顶的飞行/过渡段；
 * 3. 飞行段弧顶不低于两端高度 + 0.2m，且不超过物理米上限。
 */
export function sanitizeBallWaypoints(waypoints: TacticWaypoint[], mode: LawMode): TacticWaypoint[] {
  const sorted = sortWaypoints(waypoints.map((w) => ({ ...w })));
  const lastIndex = sorted.length - 1;
  for (let i = 0; i < sorted.length; i += 1) {
    const wp = sorted[i];
    if (i >= lastIndex) {
      delete wp.flight;
      delete wp.arcHeight;
      continue;
    }
    const next = sorted[i + 1];
    const h0 = waypointHeight(wp);
    const h1 = waypointHeight(next);
    const flight = wp.flight === true || h0 > 0 || h1 > 0;
    if (!flight) {
      delete wp.flight;
      delete wp.arcHeight;
      continue;
    }
    wp.flight = true;
    const minArc = Math.min(TACTIC_LIMITS.maxBallHeight, Math.max(h0, h1) + 0.2);
    const fallbackArc = defaultFlightArcHeight(mode, wp, next);
    const rawArc = Number.isFinite(Number(wp.arcHeight)) ? Number(wp.arcHeight) : fallbackArc;
    wp.arcHeight = Number(Math.min(TACTIC_LIMITS.maxBallHeight, Math.max(minArc, rawArc)).toFixed(2));
  }
  return sorted;
}

export function ballGroundRollBlockReason(scenario: TacticScenario, ballId: string, segmentIndex: number): string | null {
  const ball = scenario.actors.find((item) => item.id === ballId && item.kind === 'ball');
  if (!ball) return '未找到指定足球对象';
  const sorted = sortWaypoints(ball.waypoints);
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= sorted.length - 1) {
    return '所选球路段不存在或没有下一关键帧';
  }
  const h0 = waypointHeight(sorted[segmentIndex]);
  const h1 = waypointHeight(sorted[segmentIndex + 1]);
  if (h0 > 0 || h1 > 0) {
    return `地面滚动段要求两端球底都贴地（离地 0m），当前两端高度为 ${h0.toFixed(2)}m / ${h1.toFixed(2)}m；请先把两端离地高度改为 0 再切换`;
  }
  return null;
}

export function actionParticipants(cue: TacticActionCue): string[] {
  return cue.partnerId ? [cue.actorId, cue.partnerId] : [cue.actorId];
}

export function actionCuesOverlap(a: TacticActionCue, b: TacticActionCue): boolean {
  const shared = actionParticipants(a).some((id) => actionParticipants(b).includes(id));
  if (!shared) return false;
  return a.startTime < b.endTime - 0.001 && b.startTime < a.endTime - 0.001;
}

export function actionCueKindLabel(cue: Pick<TacticActionCue, 'kind' | 'foot' | 'side' | 'heightLevel' | 'partnerId'>): string {
  if (cue.kind === 'slide-tackle') return `${cue.foot === 'left' ? '左脚' : '右脚'}铲球`;
  if (cue.kind === 'header-contest') return cue.partnerId ? '双人争顶头球' : '起跳争顶头球';
  const side = cue.side === 'right' ? '右' : '左';
  const level = cue.heightLevel === 'high' ? '上' : cue.heightLevel === 'low' ? '下' : '中（平）';
  return `守门员${side}${level}扑救`;
}

export function minContestSeparationLabel(mode: LawMode): string {
  return minContestSeparationForMode(mode).toFixed(2);
}

export function validateActionCue(
  scenario: TacticScenario,
  cue: TacticActionCue,
  options: { ignoreCueId?: string; checkSeparation?: boolean } = {},
): string | null {
  if (!['slide-tackle', 'header-contest', 'goalkeeper-dive'].includes(cue.kind)) {
    return '不支持的动作类型：请选择铲球、争顶头球或守门员扑救';
  }
  const actor = scenario.actors.find((item) => item.id === cue.actorId);
  if (!actor || actor.kind !== 'player') {
    return '动作主执行者必须是场上已有的球员对象';
  }
  if (cue.kind === 'goalkeeper-dive' && !actor.isGoalkeeper) {
    return '守门员扑救只适用于守门员角色球员；请先将该球员设为守门员或选择场上球员动作';
  }
  if (cue.kind !== 'goalkeeper-dive' && actor.isGoalkeeper) {
    return '铲球和争顶头球只适用于非守门员场上球员；守门员只能执行扑救动作';
  }

  if (
    !Number.isFinite(cue.startTime) ||
    !Number.isFinite(cue.contactTime) ||
    !Number.isFinite(cue.endTime)
  ) {
    return '动作开始、接触和结束时间必须是有效数字';
  }
  if (cue.startTime < 0 || cue.endTime > scenario.duration + 1e-6) {
    return `动作时间必须位于演示总时长范围内（0–${scenario.duration}s），当前为 ${cue.startTime}s–${cue.endTime}s`;
  }
  const span = cue.endTime - cue.startTime;
  if (
    cue.contactTime - cue.startTime < 0.05 ||
    cue.endTime - cue.contactTime < 0.05 ||
    span < TACTIC_LIMITS.minActionDuration ||
    span > TACTIC_LIMITS.maxActionDuration
  ) {
    return `动作时长需在 ${TACTIC_LIMITS.minActionDuration}–${TACTIC_LIMITS.maxActionDuration} 秒之间，且接触时刻须位于开始与结束之间（${cue.startTime}s / ${cue.contactTime}s / ${cue.endTime}s 不符合要求）`;
  }

  if (cue.kind === 'slide-tackle' && cue.foot !== undefined && cue.foot !== 'left' && cue.foot !== 'right') {
    return '铲球脚只能选择 left（左脚）或 right（右脚）';
  }
  if (cue.kind === 'goalkeeper-dive') {
    if (cue.side !== undefined && cue.side !== 'left' && cue.side !== 'right') {
      return '扑救方向只能选择 left（左侧）或 right（右侧）';
    }
    if (
      cue.heightLevel !== undefined &&
      !['high', 'mid', 'low'].includes(cue.heightLevel)
    ) {
      return '扑救高度只能选择 high（高/上）、mid（中/平）或 low（低/下）';
    }
    if (cue.diveTarget !== undefined && !sanitizeDiveVector(cue.diveTarget)) {
      return '扑救目标向量 diveTarget 必须是长度在 0.05–30m 之间的有效水平向量（dx、dz 为有限数值）';
    }
  }

  if (cue.kind === 'header-contest') {
    if (cue.partnerId) {
      const partner = scenario.actors.find((item) => item.id === cue.partnerId);
      if (!partner || partner.kind !== 'player') {
        return '指定的第二名争顶球员不存在，请重新选择搭档';
      }
      if (partner.id === actor.id) {
        return '第二名争顶球员不能与主执行者是同一名球员';
      }
      if (partner.isGoalkeeper) {
        return '双人争顶搭档必须是非守门员场上球员，不能选择守门员';
      }
      if (partner.team === actor.team) {
        return '双人争顶搭档必须是对方队伍的非守门员场上球员，不能选择同队队友';
      }
      const touchId = cue.headerTouchId || cue.actorId;
      if (touchId !== cue.actorId && touchId !== cue.partnerId) {
        return '头球触球者必须是两名争顶参与者之一';
      }
      if (options.checkSeparation !== false) {
        const minSep = minContestSeparationForMode(scenario.mode);
        let minFound = Infinity;
        for (let step = 0; step <= 24; step += 1) {
          const t = cue.startTime + ((cue.endTime - cue.startTime) * step) / 24;
          const p1 = actorPointAt(actor, t);
          const p2 = actorPointAt(partner, t);
          if (p1 && p2) minFound = Math.min(minFound, Math.hypot(p1.x - p2.x, p1.y - p2.y));
        }
        if (minFound < minSep - 1e-4) {
          return `双人争顶的两名球员在争顶时间段内站位重叠或过近（最近约 ${minFound.toFixed(2)} 米，至少需要 ${minSep.toFixed(2)} 米）；请先移动两人关键帧拉开间距`;
        }
      }
    } else if (cue.headerTouchId && cue.headerTouchId !== cue.actorId) {
      return '单人争顶的触球者必须是该执行球员本人';
    }
  }

  for (const other of scenario.actionCues ?? []) {
    if (options.ignoreCueId && other.id === options.ignoreCueId) continue;
    if (other.id === cue.id && !options.ignoreCueId) continue;
    if (actionCuesOverlap(cue, other)) {
      return `时间冲突：动作「${actionCueKindLabel(cue)}」（${cue.startTime.toFixed(2)}–${cue.endTime.toFixed(2)}s）与已有「${actionCueKindLabel(other)}」（${other.startTime.toFixed(2)}–${other.endTime.toFixed(2)}s）涉及同一球员且时间重叠；同一球员同一时刻只能执行一个动作`;
    }
  }
  return null;
}

export function upsertActionCue(
  scenario: TacticScenario,
  input: TacticActionCue,
  replaceId?: string,
): { scenario: TacticScenario; error: string | null } {
  const id = (replaceId || input.id || createTacticId('cue')).slice(0, 64);
  const kind = input.kind;
  const clean: TacticActionCue = {
    id,
    kind,
    actorId: input.actorId,
    startTime: Number(Number(input.startTime).toFixed(2)),
    contactTime: Number(Number(input.contactTime).toFixed(2)),
    endTime: Number(Number(input.endTime).toFixed(2)),
  };
  if (kind === 'slide-tackle') clean.foot = input.foot === 'left' ? 'left' : 'right';
  if (kind === 'goalkeeper-dive') {
    clean.side = input.side === 'right' ? 'right' : 'left';
    clean.heightLevel = ['high', 'mid', 'low'].includes(String(input.heightLevel)) ? input.heightLevel : 'mid';
    if (input.diveTarget !== undefined && input.diveTarget !== null) {
      const dt = sanitizeDiveVector(input.diveTarget);
      if (dt) clean.diveTarget = dt;
    }
  }
  if (kind === 'header-contest') {
    if (input.partnerId) {
      clean.partnerId = input.partnerId;
      clean.headerTouchId = input.headerTouchId === input.partnerId ? input.partnerId : input.actorId;
    } else {
      clean.headerTouchId = input.actorId;
    }
  }

  const error = validateActionCue(scenario, clean, { ignoreCueId: id });
  if (error) return { scenario, error };

  const existingList = scenario.actionCues ?? [];
  const index = existingList.findIndex((item) => item.id === id);
  const next =
    index >= 0
      ? existingList.map((item) => (item.id === id ? clean : item))
      : [...existingList, clean];
  return {
    scenario: { ...scenario, actionCues: next },
    error: null,
  };
}

/**
 * 时间轴拖拽修改动作时间（纯函数、原子拒绝冲突）：
 * - part='start'：仅拖开始时刻（contact、end 不动）；
 * - part='contact'：仅拖接触时刻（夹在 start 与 end 之间）；
 * - part='end'：仅拖结束时刻（start、contact 不动）；
 * - part='move'：整体平移动作（targetSeconds 为新 startTime，contact/end 同步平移）。
 * 结果经 upsertActionCue 完整校验（时长范围、0≤start<contact<end≤总时长、同球员不重叠）；冲突或非法时保持原场景不变并返回中文原因。
 */
export function editActionCueTimeByDrag(
  scenario: TacticScenario,
  cueId: string,
  part: 'start' | 'contact' | 'end' | 'move',
  targetSeconds: number,
): {
  scenario: TacticScenario;
  error: string | null;
  normalized?: { startTime: number; contactTime: number; endTime: number };
} {
  const cue = (scenario.actionCues ?? []).find((item) => item.id === cueId);
  if (!cue) return { scenario, error: '未找到要调整的动作片段。' };
  if (!Number.isFinite(targetSeconds)) return { scenario, error: '拖动时间必须是有效数字。' };
  const minDur = TACTIC_LIMITS.minActionDuration;
  const maxDur = TACTIC_LIMITS.maxActionDuration;
  const duration = scenario.duration;
  let startTime = cue.startTime;
  let contactTime = cue.contactTime;
  let endTime = cue.endTime;

  if (part === 'move') {
    const span = cue.endTime - cue.startTime;
    const maxStart = Math.max(0, duration - span);
    const nextStart = Math.round(Math.min(maxStart, Math.max(0, targetSeconds)) * 100) / 100;
    const delta = nextStart - cue.startTime;
    startTime = Number(nextStart.toFixed(2));
    contactTime = Number((cue.contactTime + delta).toFixed(2));
    endTime = Number((cue.endTime + delta).toFixed(2));
  } else if (part === 'start') {
    const minStart = Math.max(0, cue.endTime - maxDur);
    const maxStart = Math.min(cue.contactTime - 0.08, cue.endTime - minDur);
    startTime = Number(Math.min(maxStart, Math.max(minStart, targetSeconds)).toFixed(2));
  } else if (part === 'contact') {
    const minContact = cue.startTime + 0.08;
    const maxContact = cue.endTime - 0.08;
    contactTime = Number(Math.min(maxContact, Math.max(minContact, targetSeconds)).toFixed(2));
  } else {
    const minEnd = Math.max(cue.contactTime + 0.08, cue.startTime + minDur);
    const maxEnd = Math.min(duration, cue.startTime + maxDur);
    endTime = Number(Math.min(maxEnd, Math.max(minEnd, targetSeconds)).toFixed(2));
  }

  const candidate: TacticActionCue = { ...cue, startTime, contactTime, endTime };
  const res = upsertActionCue(scenario, candidate, cueId);
  if (res.error || !res.scenario.actionCues) {
    return { scenario, error: res.error ?? '动作时间调整与其他动作冲突，未应用。' };
  }
  const saved = res.scenario.actionCues.find((c) => c.id === cueId);
  return {
    scenario: res.scenario,
    error: null,
    ...(saved ? { normalized: { startTime: saved.startTime, contactTime: saved.contactTime, endTime: saved.endTime } } : {}),
  };
}

export function removeActionCue(scenario: TacticScenario, cueId: string): TacticScenario {
  const next = (scenario.actionCues ?? []).filter((cue) => cue.id !== cueId);
  return { ...scenario, actionCues: next.length ? next : undefined };
}

function sanitizeActionCues(
  base: TacticScenario,
  rawList: unknown[],
  options: { strict: boolean; checkSeparation?: boolean },
): TacticActionCue[] {
  const accepted: TacticActionCue[] = [];
  const usedIds = new Set<string>();
  if (!Array.isArray(rawList)) {
    if (options.strict && rawList !== undefined) throw new Error('actionCues 必须是数组');
    return accepted;
  }
  if (rawList.length > TACTIC_LIMITS.maxActionCues && options.strict) {
    throw new Error(`动作片段数量超过上限（最多 ${TACTIC_LIMITS.maxActionCues} 个）`);
  }
  for (const raw of rawList.slice(0, TACTIC_LIMITS.maxActionCues)) {
    const fail = (message: string) => {
      if (options.strict) throw new Error(message);
    };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      fail('动作片段格式错误：每一项必须是对象');
      continue;
    }
    const item = raw as Record<string, unknown>;
    const kind = item.kind as TacticActionKind;
    if (!['slide-tackle', 'header-contest', 'goalkeeper-dive'].includes(kind)) {
      fail('不支持的动作类型：kind 只能是 slide-tackle、header-contest 或 goalkeeper-dive');
      continue;
    }
    let rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (!ID_RE.test(rawId) || usedIds.has(rawId)) rawId = createTacticId('cue');
    const actorId = typeof item.actorId === 'string' ? item.actorId.trim() : '';
    const candidate: TacticActionCue = {
      id: rawId,
      kind,
      actorId,
      startTime: Number(Number(item.startTime).toFixed(2)),
      contactTime: Number(Number(item.contactTime).toFixed(2)),
      endTime: Number(Number(item.endTime).toFixed(2)),
    };
    if (kind === 'slide-tackle') {
      candidate.foot = item.foot === 'left' ? 'left' : 'right';
      if (item.foot !== undefined && item.foot !== 'left' && item.foot !== 'right') {
        fail(`动作 ${rawId} 的铲球脚 foot 只能是 left 或 right`);
        continue;
      }
    }
    if (kind === 'goalkeeper-dive') {
      candidate.side = item.side === 'right' ? 'right' : 'left';
      candidate.heightLevel =
        item.heightLevel === 'high' || item.heightLevel === 'low' ? item.heightLevel : 'mid';
      if (
        (item.side !== undefined && item.side !== 'left' && item.side !== 'right') ||
        (item.heightLevel !== undefined && !['high', 'mid', 'low'].includes(String(item.heightLevel)))
      ) {
        fail(`动作 ${rawId} 的扑救方向 side 或高度 heightLevel 参数不合法`);
        continue;
      }
      if (item.diveTarget !== undefined && item.diveTarget !== null) {
        const dt = sanitizeDiveVector(item.diveTarget);
        if (!dt) {
          fail(`动作 ${rawId} 的扑救目标向量 diveTarget 不合法：需要长度在 0.05–30m 之间的有限 dx、dz`);
          continue;
        }
        candidate.diveTarget = dt;
      }
    }
    if (kind === 'header-contest') {
      if (typeof item.partnerId === 'string' && item.partnerId.trim()) candidate.partnerId = item.partnerId.trim();
      const touch = typeof item.headerTouchId === 'string' ? item.headerTouchId.trim() : '';
      candidate.headerTouchId = touch || candidate.actorId;
    }
    const error = validateActionCue(
      { ...base, actionCues: accepted },
      candidate,
      { checkSeparation: options.checkSeparation !== false },
    );
    if (error) {
      fail(error);
      continue;
    }
    usedIds.add(candidate.id);
    accepted.push(candidate);
  }
  return accepted.sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);
}

export function setBallSegmentFlight(
  scenario: TacticScenario,
  ballId: string,
  segmentIndex: number,
  flight: boolean,
  arcHeight?: number,
): TacticScenario {
  const ball = scenario.actors.find((item) => item.id === ballId && item.kind === 'ball');
  if (!ball || !Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= ball.waypoints.length - 1) {
    return scenario;
  }
  if (!flight && ballGroundRollBlockReason(scenario, ballId, segmentIndex)) {
    return scenario; // 拒绝在非贴地端点强行切回地面滚动段（UI 展示具体原因）。
  }
  const sorted = sortWaypoints(ball.waypoints);
  const target = sorted[segmentIndex];
  const nextWaypoints = ball.waypoints.map((waypoint) => {
    if (Math.abs(waypoint.t - target.t) > WAYPOINT_TIME_TOLERANCE) return { ...waypoint };
    if (!flight) {
      const { flight: _f, arcHeight: _a, ...rest } = waypoint;
      return { ...rest };
    }
    const nextWp = sorted[segmentIndex + 1];
    const base = { ...waypoint, flight: true as const };
    const rawArc = arcHeight !== undefined && Number.isFinite(arcHeight) ? arcHeight : defaultFlightArcHeight(scenario.mode, target, nextWp);
    return { ...base, arcHeight: rawArc };
  });
  const cleaned = sanitizeBallWaypoints(nextWaypoints, scenario.mode);
  return {
    ...scenario,
    actors: scenario.actors.map((item) => (item.id === ball.id ? { ...item, waypoints: cleaned } : item)),
  };
}

export function setBallWaypointHeight(
  scenario: TacticScenario,
  ballId: string,
  waypointTime: number,
  height: number,
): TacticScenario {
  const ball = scenario.actors.find((item) => item.id === ballId && item.kind === 'ball');
  if (!ball) return scenario;
  const safeHeight = Number.isFinite(height)
    ? Number(Math.min(TACTIC_LIMITS.maxBallHeight, Math.max(0, height)).toFixed(2))
    : 0;
  const nextWaypoints = ball.waypoints.map((waypoint) => {
    if (Math.abs(waypoint.t - waypointTime) > WAYPOINT_TIME_TOLERANCE) return { ...waypoint };
    const { height: _h, ...rest } = waypoint;
    return safeHeight > 0 ? { ...rest, height: safeHeight } : rest;
  });
  const cleaned = sanitizeBallWaypoints(nextWaypoints, scenario.mode);
  return {
    ...scenario,
    actors: scenario.actors.map((item) => (item.id === ball.id ? { ...item, waypoints: cleaned } : item)),
  };
}

export function createEmptyScenario(mode: LawMode): TacticScenario {
  return {
    schemaVersion: TACTIC_SCHEMA_VERSION,
    title: mode === '11' ? '十一人制战术演示' : '五人制战术演示',
    note: '',
    mode,
    duration: 8,
    actors: [],
  };
}

function sampleActors(mode: LawMode, duration: number): TacticActor[] {
  if (mode === '11') {
    const actor = (
      id: string,
      kind: TacticActorKind,
      team: TacticTeam,
      number: number,
      waypoints: Array<[number, number, number]>,
      isGoalkeeper = false,
    ): TacticActor => ({
      id,
      kind,
      team,
      number,
      isGoalkeeper: kind === 'player' && isGoalkeeper,
      waypoints: waypoints.map(([t, x, y]) => ({
        t: Math.min(t, duration),
        x,
        y,
      })),
    });
    return [
      actor('sample-attack-9', 'player', 'attack', 9, [[0, -16, 0], [3, -7, 1], [6, 5, 0], [8, 11, 0]]),
      actor('sample-attack-10', 'player', 'attack', 10, [[0, -10, 7], [2.5, -5, 5], [5, 2, 4], [8, 8, 2]]),
      actor('sample-attack-7', 'player', 'attack', 7, [[0, -24, -16], [3, -13, -18], [6, 0, -17], [8, 9, -12]]),
      actor('sample-defense-4', 'player', 'defense', 4, [[0, 2, 2], [3, -2, 1], [6, 4, 0], [8, 12, 0]]),
      actor('sample-defense-5', 'player', 'defense', 5, [[0, -6, 1], [3, -7, 2], [6, 0, -1], [8, 8, -2]]),
      actor('sample-defense-6', 'player', 'defense', 6, [[0, -18, -3], [3, -11, -6], [6, -1, -8], [8, 6, -9]]),
      actor('sample-defense-1', 'player', 'defense', 1, [[0, 43, 0], [4, 42, 0], [8, 37, 0]], true),
      actor('sample-ball', 'ball', 'ball', 0, [[0, -16, -0.8], [2, -12, 4], [4, -5, 4], [6, 5, 0], [8, 11, 0]]),
    ];
  }
  return [
    {
      id: 'sample-futsal-attack-10',
      kind: 'player',
      team: 'attack',
      number: 10,
      waypoints: [
        { t: 0, x: -10, y: 0 },
        { t: 3, x: -4, y: 2 },
        { t: 6, x: 4, y: 1 },
        { t: 8, x: 8, y: 0 },
      ],
    },
    {
      id: 'sample-futsal-attack-7',
      kind: 'player',
      team: 'attack',
      number: 7,
      waypoints: [
        { t: 0, x: -14, y: 6 },
        { t: 3, x: -6, y: 7 },
        { t: 6, x: 3, y: 6 },
        { t: 8, x: 9, y: 4 },
      ],
    },
    {
      id: 'sample-futsal-defense-4',
      kind: 'player',
      team: 'defense',
      number: 4,
      waypoints: [
        { t: 0, x: -1, y: 1 },
        { t: 3, x: -2, y: 2 },
        { t: 6, x: 3, y: 1 },
        { t: 8, x: 8, y: 0 },
      ],
    },
    {
      id: 'sample-futsal-defense-5',
      kind: 'player',
      team: 'defense',
      number: 5,
      waypoints: [
        { t: 0, x: 4, y: -5 },
        { t: 3, x: 2, y: -4 },
        { t: 6, x: 8, y: 1 },
        { t: 8, x: 13, y: 2 },
      ],
    },
    {
      id: 'sample-futsal-defense-1',
      kind: 'player',
      team: 'defense',
      number: 1,
      isGoalkeeper: true,
      waypoints: [
        { t: 0, x: 17, y: 0 },
        { t: 4, x: 16, y: 0 },
        { t: 8, x: 13, y: -1 },
      ],
    },
    {
      id: 'sample-futsal-ball',
      kind: 'ball',
      team: 'ball',
      number: 0,
      waypoints: [
        { t: 0, x: -10, y: -0.8 },
        { t: 2, x: -7, y: 3 },
        { t: 4, x: -1, y: 3 },
        { t: 6, x: 4, y: 1 },
        { t: 8, x: 8, y: 0 },
      ],
    },
  ];
}

export function createSampleScenario(mode: LawMode): TacticScenario {
  return {
    schemaVersion: TACTIC_SCHEMA_VERSION,
    title: mode === '11' ? '示例：边路推进与肋部直塞' : '示例：五人制快速反击',
    note: mode === '11'
      ? '从左侧组织推进，10 号回撤接应后向肋部送出直塞，9 号前插完成终结。可在时间轴上移动关键帧修改跑位。'
      : '后场断球后快速向前推进，7 号沿边路拉开宽度，10 号中路跟进完成射门。',
    mode,
    duration: 8,
    actors: sampleActors(mode, 8),
  };
}

/**
 * 内置动作与空中传球演示：一次右脚铲球、一次双人争顶头球（明确主触球者）、
 * 守门员左下低扑与右上高扑，以及地面到地面有明显弧顶的空中传球和落地后继续地面滚动。
 */
/**
 * 内置动作演示的空间编排与球路关键帧（物理米）。
 * 由真实 Quaternius 骨骼世界坐标离线反算生成：在 contactTime 处脚背中点、指定触球者前额、双手掌心区域
 * 与足球球心的球面间隙约 0.01m；高扑球底 1.75–1.76m 低于 2.44m/2.0m 横梁；对手争顶横向间距 2.85m（切赛制缩放后仍满足下限）。
 */
const ACTION_DEMO_LAYOUT = {
  "11": {
    "actors": [
      {
        "id": "demo-action-slide",
        "kind": "player",
        "team": "attack",
        "number": 9,
        "waypoints": [
          {
            "t": 0,
            "x": -8.2,
            "y": -4.8
          },
          {
            "t": 1,
            "x": -6,
            "y": -4
          },
          {
            "t": 2,
            "x": -4.2,
            "y": -3.3
          },
          {
            "t": 3.6,
            "x": -2.3,
            "y": -2.7
          },
          {
            "t": 12,
            "x": 0.5,
            "y": -1.8
          }
        ]
      },
      {
        "id": "demo-action-slide-mark",
        "kind": "player",
        "team": "defense",
        "number": 6,
        "waypoints": [
          {
            "t": 0,
            "x": -6.5,
            "y": -1.4
          },
          {
            "t": 2,
            "x": -3.2,
            "y": -1.1
          },
          {
            "t": 4,
            "x": -1.5,
            "y": -0.8
          },
          {
            "t": 12,
            "x": 1.5,
            "y": -0.2
          }
        ]
      },
      {
        "id": "demo-action-header",
        "kind": "player",
        "team": "attack",
        "number": 7,
        "waypoints": [
          {
            "t": 0,
            "x": 7.454,
            "y": 1.668
          },
          {
            "t": 1.8,
            "x": 5.352,
            "y": 0.734
          },
          {
            "t": 3,
            "x": 3.25,
            "y": -0.2
          },
          {
            "t": 4.6,
            "x": 1.88,
            "y": -0.809
          },
          {
            "t": 12,
            "x": -4.518,
            "y": -3.651
          }
        ]
      },
      {
        "id": "demo-action-header-opp",
        "kind": "player",
        "team": "defense",
        "number": 4,
        "waypoints": [
          {
            "t": 0,
            "x": 8.611,
            "y": -0.937
          },
          {
            "t": 1.8,
            "x": 6.509,
            "y": -1.871
          },
          {
            "t": 3,
            "x": 4.407,
            "y": -2.804
          },
          {
            "t": 4.6,
            "x": 3.037,
            "y": -3.413
          },
          {
            "t": 12,
            "x": -3.361,
            "y": -6.255
          }
        ]
      },
      {
        "id": "demo-action-gk-low",
        "kind": "player",
        "team": "defense",
        "number": 1,
        "isGoalkeeper": true,
        "waypoints": [
          {
            "t": 0,
            "x": -2.225,
            "y": 3.692
          },
          {
            "t": 4,
            "x": -2.125,
            "y": 3.742
          },
          {
            "t": 5,
            "x": -1.825,
            "y": 3.892
          },
          {
            "t": 6.4,
            "x": -1.325,
            "y": 3.792
          },
          {
            "t": 12,
            "x": -1.025,
            "y": 3.792
          }
        ]
      },
      {
        "id": "demo-action-gk-high",
        "kind": "player",
        "team": "defense",
        "number": 13,
        "isGoalkeeper": true,
        "waypoints": [
          {
            "t": 0,
            "x": -7.842,
            "y": 0.815
          },
          {
            "t": 6.7,
            "x": -7.742,
            "y": 0.765
          },
          {
            "t": 7.6,
            "x": -7.442,
            "y": 0.615
          },
          {
            "t": 9.2,
            "x": -7.042,
            "y": 0.415
          },
          {
            "t": 12,
            "x": -6.842,
            "y": 0.415
          }
        ]
      }
    ],
    "ballWaypoints": [
      {
        "t": 0,
        "x": -7.306,
        "y": 2.04
      },
      {
        "t": 0.7,
        "x": -6.192,
        "y": 0.626,
        "flight": true,
        "arcHeight": 2.5
      },
      {
        "t": 2,
        "x": -3.343,
        "y": -2.986,
        "flight": true,
        "arcHeight": 2.41
      },
      {
        "t": 3,
        "x": 2.928,
        "y": -0.287,
        "height": 1.86,
        "flight": true,
        "arcHeight": 2.51
      },
      {
        "t": 5,
        "x": -1.5299,
        "y": 2.4839,
        "height": 0.3592,
        "flight": true,
        "arcHeight": 2.8
      },
      {
        "t": 7.6,
        "x": -6.8122,
        "y": 1.6391,
        "height": 1.725,
        "flight": true,
        "arcHeight": 2.6
      },
      {
        "t": 8.8,
        "x": -5.809,
        "y": 1.778
      },
      {
        "t": 12,
        "x": -3.509,
        "y": 2.278
      }
    ],
    "actionCues": [
      {
        "id": "cue-demo-slide-right",
        "kind": "slide-tackle",
        "actorId": "demo-action-slide",
        "foot": "right",
        "startTime": 1,
        "contactTime": 2,
        "endTime": 3.6
      },
      {
        "id": "cue-demo-header-contest",
        "kind": "header-contest",
        "actorId": "demo-action-header",
        "partnerId": "demo-action-header-opp",
        "headerTouchId": "demo-action-header",
        "startTime": 1.8,
        "contactTime": 3,
        "endTime": 4.6
      },
      {
        "id": "cue-demo-gk-low-left",
        "kind": "goalkeeper-dive",
        "actorId": "demo-action-gk-low",
        "side": "left",
        "heightLevel": "low",
        "startTime": 4,
        "contactTime": 5,
        "endTime": 6.4
      },
      {
        "id": "cue-demo-gk-high-right",
        "kind": "goalkeeper-dive",
        "actorId": "demo-action-gk-high",
        "side": "right",
        "heightLevel": "high",
        "startTime": 6.7,
        "contactTime": 7.6,
        "endTime": 9.2
      }
    ]
  },
  "futsal": {
    "actors": [
      {
        "id": "demo-action-slide",
        "kind": "player",
        "team": "attack",
        "number": 9,
        "waypoints": [
          {
            "t": 0,
            "x": -8.2,
            "y": -4.8
          },
          {
            "t": 1,
            "x": -6,
            "y": -4
          },
          {
            "t": 2,
            "x": -4.2,
            "y": -3.3
          },
          {
            "t": 3.6,
            "x": -2.3,
            "y": -2.7
          },
          {
            "t": 12,
            "x": 0.5,
            "y": -1.8
          }
        ]
      },
      {
        "id": "demo-action-slide-mark",
        "kind": "player",
        "team": "defense",
        "number": 6,
        "waypoints": [
          {
            "t": 0,
            "x": -6.5,
            "y": -1.4
          },
          {
            "t": 2,
            "x": -3.2,
            "y": -1.1
          },
          {
            "t": 4,
            "x": -1.5,
            "y": -0.8
          },
          {
            "t": 12,
            "x": 1.5,
            "y": -0.2
          }
        ]
      },
      {
        "id": "demo-action-header",
        "kind": "player",
        "team": "attack",
        "number": 7,
        "waypoints": [
          {
            "t": 0,
            "x": 7.456,
            "y": 1.651
          },
          {
            "t": 1.8,
            "x": 5.351,
            "y": 0.724
          },
          {
            "t": 3,
            "x": 3.246,
            "y": -0.203
          },
          {
            "t": 4.6,
            "x": 1.874,
            "y": -0.808
          },
          {
            "t": 12,
            "x": -4.532,
            "y": -3.63
          }
        ]
      },
      {
        "id": "demo-action-header-opp",
        "kind": "player",
        "team": "defense",
        "number": 4,
        "waypoints": [
          {
            "t": 0,
            "x": 8.605,
            "y": -0.957
          },
          {
            "t": 1.8,
            "x": 6.5,
            "y": -1.884
          },
          {
            "t": 3,
            "x": 4.395,
            "y": -2.811
          },
          {
            "t": 4.6,
            "x": 3.023,
            "y": -3.416
          },
          {
            "t": 12,
            "x": -3.383,
            "y": -6.238
          }
        ]
      },
      {
        "id": "demo-action-gk-low",
        "kind": "player",
        "team": "defense",
        "number": 1,
        "isGoalkeeper": true,
        "waypoints": [
          {
            "t": 0,
            "x": -2.22,
            "y": 3.703
          },
          {
            "t": 4,
            "x": -2.12,
            "y": 3.753
          },
          {
            "t": 5,
            "x": -1.82,
            "y": 3.903
          },
          {
            "t": 6.4,
            "x": -1.32,
            "y": 3.803
          },
          {
            "t": 12,
            "x": -1.02,
            "y": 3.803
          }
        ]
      },
      {
        "id": "demo-action-gk-high",
        "kind": "player",
        "team": "defense",
        "number": 13,
        "isGoalkeeper": true,
        "waypoints": [
          {
            "t": 0,
            "x": -7.842,
            "y": 0.844
          },
          {
            "t": 6.7,
            "x": -7.742,
            "y": 0.794
          },
          {
            "t": 7.6,
            "x": -7.442,
            "y": 0.644
          },
          {
            "t": 9.2,
            "x": -7.042,
            "y": 0.444
          },
          {
            "t": 12,
            "x": -6.842,
            "y": 0.444
          }
        ]
      }
    ],
    "ballWaypoints": [
      {
        "t": 0,
        "x": -7.314,
        "y": 2.05
      },
      {
        "t": 0.7,
        "x": -6.2,
        "y": 0.635,
        "flight": true,
        "arcHeight": 2.5
      },
      {
        "t": 2,
        "x": -3.355,
        "y": -2.979,
        "flight": true,
        "arcHeight": 2.42
      },
      {
        "t": 3,
        "x": 2.933,
        "y": -0.285,
        "height": 1.87,
        "flight": true,
        "arcHeight": 2.52
      },
      {
        "t": 5,
        "x": -1.5256,
        "y": 2.5044,
        "height": 0.3686,
        "flight": true,
        "arcHeight": 2.8
      },
      {
        "t": 7.6,
        "x": -6.8149,
        "y": 1.6613,
        "height": 1.7284,
        "flight": true,
        "arcHeight": 2.6
      },
      {
        "t": 8.8,
        "x": -5.812,
        "y": 1.805
      },
      {
        "t": 12,
        "x": -3.512,
        "y": 2.305
      }
    ],
    "actionCues": [
      {
        "id": "cue-demo-slide-right",
        "kind": "slide-tackle",
        "actorId": "demo-action-slide",
        "foot": "right",
        "startTime": 1,
        "contactTime": 2,
        "endTime": 3.6
      },
      {
        "id": "cue-demo-header-contest",
        "kind": "header-contest",
        "actorId": "demo-action-header",
        "partnerId": "demo-action-header-opp",
        "headerTouchId": "demo-action-header",
        "startTime": 1.8,
        "contactTime": 3,
        "endTime": 4.6
      },
      {
        "id": "cue-demo-gk-low-left",
        "kind": "goalkeeper-dive",
        "actorId": "demo-action-gk-low",
        "side": "left",
        "heightLevel": "low",
        "startTime": 4,
        "contactTime": 5,
        "endTime": 6.4
      },
      {
        "id": "cue-demo-gk-high-right",
        "kind": "goalkeeper-dive",
        "actorId": "demo-action-gk-high",
        "side": "right",
        "heightLevel": "high",
        "startTime": 6.7,
        "contactTime": 7.6,
        "endTime": 9.2
      }
    ]
  }
} as unknown as Record<LawMode, {
  actors: Array<{
    id: string;
    kind: 'player';
    team: TacticTeam;
    number: number;
    isGoalkeeper?: boolean;
    waypoints: TacticWaypoint[];
  }>;
  ballWaypoints: TacticWaypoint[];
  actionCues: TacticActionCue[];
}>;

export function createActionDemoScenario(mode: LawMode): TacticScenario {
  const data = ACTION_DEMO_LAYOUT[mode];
  const players: TacticActor[] = data.actors.map((item) => ({
    id: item.id,
    kind: 'player',
    team: item.team,
    number: item.number,
    isGoalkeeper: item.isGoalkeeper === true,
    waypoints: item.waypoints.map((w) => ({ ...w })),
  }));
  const ball: TacticActor = {
    id: 'demo-action-ball',
    kind: 'ball',
    team: 'ball',
    number: 0,
    isGoalkeeper: false,
    waypoints: data.ballWaypoints.map((w) => ({ ...w })),
  };
  const scenario: TacticScenario = {
    schemaVersion: TACTIC_SCHEMA_VERSION,
    title: mode === '11' ? '动作演示：铲球、争顶、扑救与空中传球' : '五人制动作演示：对抗、扑救与空中传球',
    note: '动作片段只复现指定时段的表演与接触标注，不自动判定犯规、越位或进球；足球路线由关键帧与飞行段独立决定。所有高度均为物理米（与球门高度同尺度）。点击动作标记可跳到接触时刻并聚焦镜头。',
    mode,
    duration: 12,
    actors: [...players, ball],
    actionCues: data.actionCues.map((cue) => ({ ...cue })),
  };
  return normalizeTacticScenario(scenario, { strictActionCues: true });
}

function normalizeNumber(value: unknown, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(99, Math.max(1, Math.round(number)));
}

function normalizeActor(raw: unknown, mode: LawMode, duration: number, index: number, strict = false): TacticActor | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const kind: TacticActorKind = value.kind === 'ball' ? 'ball' : 'player';
  const team: TacticTeam =
    kind === 'ball' ? 'ball' : value.team === 'defense' ? 'defense' : 'attack';
  const rawId = typeof value.id === 'string' ? value.id.trim() : '';
  const id = ID_RE.test(rawId) ? rawId : createTacticId(kind === 'ball' ? 'ball' : 'player');
  const number = kind === 'ball' ? 0 : normalizeNumber(value.number, index + 1);
  const isGoalkeeper = kind === 'player' && value.isGoalkeeper === true;
  const rawWaypoints = Array.isArray(value.waypoints) ? value.waypoints : [];
  const waypoints: TacticWaypoint[] = [];
  for (const rawWaypoint of rawWaypoints.slice(0, TACTIC_LIMITS.maxWaypointsPerActor)) {
    if (!rawWaypoint || typeof rawWaypoint !== 'object' || Array.isArray(rawWaypoint)) continue;
    const item = rawWaypoint as Record<string, unknown>;
    const x = Number(item.x);
    const y = Number(item.y);
    const t = Number(item.t);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) continue;
    const point = clampTacticPoint({ x, y }, mode);
    const time = Number(clampTacticTime(t, duration).toFixed(2));
    const baseWp: TacticWaypoint = { t: time, ...point };
    if (kind === 'ball') {
      const rawH = Number(item.height);
      if (Number.isFinite(rawH) && rawH > 0) {
        baseWp.height = Number(Math.min(TACTIC_LIMITS.maxBallHeight, rawH).toFixed(2));
      }
      if (item.flight === true) baseWp.flight = true;
      if (item.flight === true && Number.isFinite(Number(item.arcHeight))) {
        baseWp.arcHeight = Number(Number(item.arcHeight).toFixed(2));
      }
    }
    const duplicateIndex = waypoints.findIndex((existing) => Math.abs(existing.t - time) <= WAYPOINT_TIME_TOLERANCE);
    if (duplicateIndex >= 0) waypoints[duplicateIndex] = baseWp;
    else waypoints.push(baseWp);
  }
  const sortedWaypoints = kind === 'ball' ? sanitizeBallWaypoints(waypoints, mode) : sortWaypoints(waypoints);
  if (sortedWaypoints.length === 0) return null;
  const result: TacticActor = { id, kind, team, number, isGoalkeeper, waypoints: sortedWaypoints };
  if (kind === 'player' && value.facing !== undefined && value.facing !== null) {
    const f = Number(value.facing);
    if (Number.isFinite(f)) {
      result.facing = Number(normalizeAngleRadians(f).toFixed(4));
    } else if (strict) {
      throw new Error(`球员 ${id} 的身体朝向 facing 必须是有限数值（弧度）`);
    }
  }
  return result;
}

export function normalizeTacticScenario(
  input: unknown,
  options: { strictActionCues?: boolean } = {},
): TacticScenario {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('演示文件格式错误：需要包含场景 JSON 对象');
  }
  const value = input as Record<string, unknown>;
  const mode: LawMode = value.mode === 'futsal' ? 'futsal' : value.mode === '11' ? '11' : (() => {
    throw new Error('演示文件格式错误：mode 只能是 11 或 futsal');
  })();
  const rawDuration = Number(value.duration);
  const duration = Number.isFinite(rawDuration)
    ? Math.min(TACTIC_LIMITS.maxDuration, Math.max(TACTIC_LIMITS.minDuration, Math.round(rawDuration * 10) / 10))
    : 8;
  const title = typeof value.title === 'string' ? value.title.trim().slice(0, TACTIC_LIMITS.maxTitleLength) : '';
  const note = typeof value.note === 'string' ? value.note.trim().slice(0, TACTIC_LIMITS.maxNoteLength) : '';
  const rawActors = Array.isArray(value.actors) ? value.actors : [];
  const actors: TacticActor[] = [];
  const usedIds = new Set<string>();
  let hasBall = false;
  for (const rawActor of rawActors.slice(0, TACTIC_LIMITS.maxActors)) {
    const actor = normalizeActor(rawActor, mode, duration, actors.length, Boolean(options.strictActionCues));
    if (!actor) continue;
    if (actor.kind === 'ball') {
      if (hasBall) continue;
      hasBall = true;
    }
    if (usedIds.has(actor.id)) actor.id = createTacticId(actor.kind === 'ball' ? 'ball' : 'player');
    usedIds.add(actor.id);
    actors.push(actor);
  }
  const result: TacticScenario = {
    schemaVersion: TACTIC_SCHEMA_VERSION,
    title: title || '未命名战术演示',
    note,
    mode,
    duration,
    actors,
  };
  // 严格模式下任何非 undefined 且非数组的 actionCues（字符串/null/普通对象等）都直接拒绝，不静默当作无动作。
  const rawActionCues = value.actionCues === undefined ? [] : value.actionCues;
  const cues = sanitizeActionCues(result, rawActionCues as unknown[], {
    strict: options.strictActionCues === true,
  });
  if (cues.length > 0) result.actionCues = cues;
  if (typeof value.id === 'string' && value.id.trim()) result.id = value.id.trim().slice(0, 80);
  if (typeof value.updatedAt === 'string' && value.updatedAt.trim()) result.updatedAt = value.updatedAt;
  const invariantError = validateScenarioInvariants(result);
  if (invariantError) {
    if (options.strictActionCues === true) throw new Error(invariantError);
    // 宽松模式兜底清掉仍违反不变量的动作，保证返回状态恒可严格序列化。
    result.actionCues = (result.actionCues ?? []).filter(
      (c) => validateActionCue(result, c, { ignoreCueId: c.id }) === null,
    );
    if (result.actionCues.length === 0) delete result.actionCues;
  }
  return result;
}

export function validateScenarioInvariants(scenario: TacticScenario): string | null {
  for (const cue of scenario.actionCues ?? []) {
    const err = validateActionCue(scenario, cue, { ignoreCueId: cue.id });
    if (err) return err;
  }
  for (const actor of scenario.actors) {
    if (actor.kind !== 'ball') continue;
    const wps = sortWaypoints(actor.waypoints);
    const last = wps[wps.length - 1];
    if (last && (last.flight || last.arcHeight !== undefined)) {
      return '足球最后一个关键帧不能保留飞行段或弧顶高度标记（它后面没有球路段）';
    }
    for (let i = 0; i < wps.length - 1; i += 1) {
      if (!wps[i].flight && (waypointHeight(wps[i]) > 0 || waypointHeight(wps[i + 1]) > 0)) {
        return `第 ${i + 1} 段被标为地面滚动段，但端点离地高度不为 0；地面滚动段必须全程贴地`;
      }
    }
  }
  return null;
}

export function summarizeAffectedCues(cues: TacticActionCue[]): string {
  const counts = new Map<string, number>();
  for (const cue of cues) {
    const label = actionCueKindLabel(cue);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const detail = Array.from(counts.entries()).map(([label, n]) => `${label} ${n} 个`).join('、');
  return `共 ${cues.length} 个动作片段${detail ? `（${detail}）` : ''}`;
}

/** 预览删除球员会连带移除哪些动作（纯函数，不修改场景）。 */
export function previewRemoveActorCues(scenario: TacticScenario, actorId: string): { cues: TacticActionCue[]; count: number; summary: string } {
  const cues = (scenario.actionCues ?? []).filter((cue) => cue.actorId === actorId || cue.partnerId === actorId);
  return { cues, count: cues.length, summary: summarizeAffectedCues(cues) };
}

/** 预览修改演示时长会连带移除哪些动作（纯函数，不修改场景）。 */
export function previewDurationChangeCues(scenario: TacticScenario, nextDurationRaw: number): { nextDuration: number; cues: TacticActionCue[]; count: number; summary: string } {
  const nextDuration = Math.min(
    TACTIC_LIMITS.maxDuration,
    Math.max(TACTIC_LIMITS.minDuration, Math.round(nextDurationRaw * 10) / 10),
  );
  if (nextDuration >= scenario.duration) return { nextDuration, cues: [], count: 0, summary: '' };
  const after = setScenarioDuration(scenario, nextDuration);
  const keptIds = new Set((after.actionCues ?? []).map((c) => c.id));
  const cues = (scenario.actionCues ?? []).filter((c) => !keptIds.has(c.id));
  return { nextDuration, cues, count: cues.length, summary: summarizeAffectedCues(cues) };
}

class DraftStorageWriteError extends Error {
  constructor(cause: unknown) {
    super('localStorage write failed');
    this.name = 'DraftStorageWriteError';
    void cause;
  }
}

export function describeDraftSaveError(error: unknown): string {
  if (error instanceof DraftStorageWriteError) {
    return '本机浏览器存储写入失败（空间不足、隐私模式或存储被禁用），本次草稿未保存；场景数据本身有效。';
  }
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return `动作或球路数据不满足保存约束，本机草稿未写入：${msg || '未知校验错误'}。请先调整数据，场景不会被自动删减。`;
}

export function writeScenarioDraftToStorage(storage: Pick<Storage, 'setItem'>, key: string, scenario: TacticScenario): string {
  const serialized = serializeTacticScenario(scenario);
  try {
    storage.setItem(key, serialized);
  } catch (error) {
    throw new DraftStorageWriteError(error);
  }
  return serialized;
}

export interface ActionMarkerLayoutItem {
  cue: TacticActionCue;
  lane: number;
  leftPx: number;
  widthPx: number;
  topPx: number;
  heightPx: number;
}

export interface ActionMarkerLayout {
  laneCount: number;
  trackHeightPx: number;
  items: ActionMarkerLayoutItem[];
}

/**
 * 时间轴动作标记像素布局：按实际像素矩形贪心分 Lane（含最小触摸宽度预留和 2px 间隙），
 * 不同 Lane 上下堆叠，保证任意两个标记矩形绝不相互遮挡且手机端拥有足够点击命中尺寸。
 */
export function computeActionMarkerLayout(
  cues: TacticActionCue[],
  duration: number,
  trackWidth: number,
): ActionMarkerLayout {
  const w = Math.max(120, Number.isFinite(trackWidth) ? trackWidth : 560);
  const safeDuration = Math.max(0.1, Number.isFinite(duration) ? duration : 1);
  const narrow = w < 480;
  const minWidthPx = narrow ? 72 : 60;
  const heightPx = narrow ? 32 : 26;
  const lanePitch = narrow ? 38 : 32;
  const pad = 6;
  const minW = Math.min(minWidthPx, w);

  const boxes = cues.map((cue) => {
    const naturalWidth = Math.max(0, ((cue.endTime - cue.startTime) / safeDuration) * w);
    const widthPx = Math.min(w, Math.max(minW, naturalWidth));
    const rawLeft = (cue.startTime / safeDuration) * w;
    const leftPx = Math.max(0, Math.min(w - widthPx, rawLeft));
    return { cue, leftPx, widthPx, lane: 0 };
  });
  boxes.sort((a, b) => a.leftPx - b.leftPx || a.cue.endTime - b.cue.endTime || a.cue.id.localeCompare(b.cue.id));

  const laneRights: number[] = [];
  for (const box of boxes) {
    let lane = laneRights.findIndex((rightEdge) => box.leftPx >= rightEdge + 2);
    if (lane < 0) {
      lane = laneRights.length;
      laneRights.push(box.leftPx + box.widthPx);
    } else {
      laneRights[lane] = box.leftPx + box.widthPx;
    }
    box.lane = lane;
  }
  const laneCount = Math.max(1, laneRights.length);
  const items = boxes.map((box) => ({
    cue: box.cue,
    lane: box.lane,
    leftPx: Number(box.leftPx.toFixed(2)),
    widthPx: Number(box.widthPx.toFixed(2)),
    topPx: pad + box.lane * lanePitch,
    heightPx,
  }));
  return {
    laneCount,
    trackHeightPx: cues.length > 0 ? laneCount * lanePitch + pad * 2 - (lanePitch - heightPx) : 44,
    items,
  };
}

export function actionMarkerShortLabel(cue: TacticActionCue): string {
  if (cue.kind === 'slide-tackle') return cue.foot === 'left' ? '左铲' : '右铲';
  if (cue.kind === 'header-contest') return cue.partnerId ? '双人争顶' : '争顶';
  return `扑${cue.heightLevel === 'high' ? '高' : cue.heightLevel === 'low' ? '低' : '平'}${cue.side === 'right' ? '右' : '左'}`;
}

export function serializeTacticScenario(scenario: TacticScenario): string {
  const normalized = normalizeTacticScenario(scenario, { strictActionCues: true });
  const invariantError = validateScenarioInvariants(normalized);
  if (invariantError) throw new Error(invariantError);
  return JSON.stringify(normalized, null, 2);
}

export function parseTacticScenarioJson(text: string): TacticScenario {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('无法读取该文件：不是有效的 JSON 文件');
  }
  return normalizeTacticScenario(parsed, { strictActionCues: true });
}

export function formatTacticTime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const whole = Math.floor(safe);
  const tenths = Math.floor((safe - whole) * 10);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}.${tenths}`;
}


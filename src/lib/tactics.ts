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
  /** 战术沙盘中兼顾可读性的渲染半径，滚动计算与其一致以保证贴地无滑移。 */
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

function ballVisualRadius(officialRadius: number, tokenScale: number): number {
  // 原沙盘的固定球半径为 tokenScale * 0.28；按官方半径比例区分赛制，并收敛到原值的约 0.68 倍。
  return tokenScale * 0.19 * (officialRadius / REFERENCE_11_BALL_RADIUS_M);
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
  return {
    ...actor,
    waypoints: sortWaypoints(waypoints).slice(-TACTIC_LIMITS.maxWaypointsPerActor),
  };
}

export function removeWaypoint(actor: TacticActor, time: number): TacticActor {
  if (actor.waypoints.length <= 1) return actor;
  return {
    ...actor,
    waypoints: actor.waypoints.filter((item) => Math.abs(item.t - time) > WAYPOINT_TIME_TOLERANCE),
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
  return { ...actor, waypoints };
}

export function resetActorPath(actor: TacticActor, time: number, duration = 60): TacticActor {
  const point = actorPointAt(actor, time);
  if (!point) return actor;
  return {
    ...actor,
    waypoints: [{ t: clampTacticTime(time, duration), x: point.x, y: point.y }],
  };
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
    actors: scenario.actors.map((actor) => ({
      ...actor,
      waypoints: dedupeWaypoints(
        actor.waypoints.map((waypoint) => ({ ...waypoint, t: clampTacticTime(waypoint.t, nextDuration) })),
      ),
    })),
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
  const actors = scenario.actors.map((actor) => ({
    ...actor,
    waypoints: actor.waypoints.map((waypoint) => {
      const point = clampTacticPoint({ x: waypoint.x * scaleX, y: waypoint.y * scaleY }, mode);
      if (actor.kind !== 'ball') return { t: waypoint.t, x: point.x, y: point.y };
      return { ...waypoint, x: point.x, y: point.y };
    }),
  }));
  return { ...scenario, mode, actors };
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

export function defaultFlightArcHeight(mode: LawMode, from: TacticWaypoint, to: TacticWaypoint): number {
  const h0 = waypointHeight(from);
  const h1 = waypointHeight(to);
  const horizontal = Math.hypot(to.x - from.x, to.y - from.y);
  const lift = Math.max(TACTIC_PITCHES[mode].tokenScale * 1.15, horizontal * 0.32);
  const raw = Math.max(h0, h1) + lift;
  return Number(Math.min(TACTIC_LIMITS.maxBallHeight, raw).toFixed(2));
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
  const sorted = sortWaypoints(ball.waypoints);
  const target = sorted[segmentIndex];
  const nextWaypoints = ball.waypoints.map((waypoint) => {
    if (Math.abs(waypoint.t - target.t) > WAYPOINT_TIME_TOLERANCE) return waypoint;
    if (!flight) {
      const { flight: _f, arcHeight: _a, ...rest } = waypoint;
      return rest;
    }
    const nextWp = sorted[segmentIndex + 1];
    const h0 = waypointHeight(target);
    const h1 = waypointHeight(nextWp);
    const minArc = Math.min(TACTIC_LIMITS.maxBallHeight, Math.max(h0, h1) + 0.2);
    const rawArc = arcHeight !== undefined && Number.isFinite(arcHeight) ? arcHeight : defaultFlightArcHeight(scenario.mode, target, nextWp);
    const cleanArc = Number(Math.min(TACTIC_LIMITS.maxBallHeight, Math.max(minArc, rawArc)).toFixed(2));
    return { ...waypoint, flight: true, arcHeight: cleanArc };
  });
  return {
    ...scenario,
    actors: scenario.actors.map((item) => (item.id === ball.id ? { ...item, waypoints: sortWaypoints(nextWaypoints) } : item)),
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
    if (Math.abs(waypoint.t - waypointTime) > WAYPOINT_TIME_TOLERANCE) return waypoint;
    const { height: _h, ...rest } = waypoint;
    return safeHeight > 0 ? { ...rest, height: safeHeight } : rest;
  });
  const sorted = sortWaypoints(nextWaypoints);
  // 若关键帧高度上调超过相邻飞行段原弧顶，则同步抬高该段弧顶以保持真实弧线。
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const from = sorted[i];
    if (!from.flight) continue;
    const minArc = Math.min(TACTIC_LIMITS.maxBallHeight, Math.max(waypointHeight(from), waypointHeight(sorted[i + 1])) + 0.2);
    const rawArc = Number.isFinite(Number(from.arcHeight)) ? Number(from.arcHeight) : minArc;
    if (rawArc < minArc - 1e-6) {
      from.arcHeight = Number(minArc.toFixed(2));
    }
  }
  return {
    ...scenario,
    actors: scenario.actors.map((item) => (item.id === ball.id ? { ...item, waypoints: sorted } : item)),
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
export function createActionDemoScenario(mode: LawMode): TacticScenario {
  const pitch = TACTIC_PITCHES[mode];
  const s = pitch.length / TACTIC_PITCHES['11'].length;
  const heightScale = pitch.tokenScale / TACTIC_PITCHES['11'].tokenScale;
  const refPoint = (
    t: number,
    xr: number,
    yr: number,
    extra: { height?: number; flight?: boolean; arcHeight?: number } = {},
  ): TacticWaypoint => ({
    t,
    x: Number((xr * s).toFixed(2)),
    y: Number((yr * s).toFixed(2)),
    ...extra,
  });
  const actor = (
    id: string,
    kind: TacticActorKind,
    team: TacticTeam,
    number: number,
    waypoints: TacticWaypoint[],
    isGoalkeeper = false,
  ): TacticActor => ({
    id,
    kind,
    team,
    number,
    isGoalkeeper: kind === 'player' && isGoalkeeper,
    waypoints,
  });

  const scenario: TacticScenario = {
    schemaVersion: TACTIC_SCHEMA_VERSION,
    title: mode === '11' ? '动作演示：铲球、争顶、扑救与空中传球' : '五人制动作演示：对抗、扑救与空中传球',
    note: '动作片段只复现指定时段的表演与接触标注，不自动判定犯规、越位或进球；足球路线由关键帧与飞行段独立决定。点击球员或足球可在右侧面板编辑动作与飞行段。',
    mode,
    duration: 12,
    actors: [
      actor('demo-action-slide', 'player', 'attack', 9, [
        refPoint(0, -15, -12),
        refPoint(1.0, -10, -12),
        refPoint(2.0, -6.0, -12),
        refPoint(3.0, -3.8, -12),
        refPoint(3.8, -2.5, -12),
        refPoint(12, -1, -12),
      ]),
      actor('demo-action-header', 'player', 'attack', 7, [
        refPoint(0, -7, -8.0),
        refPoint(2.0, -2.2, -8.2),
        refPoint(3.0, 0.3, -8.0),
        refPoint(3.5, 1.3, -8.0),
        refPoint(4.6, 3.0, -8.0),
        refPoint(12, 5, -8.0),
      ]),
      actor('demo-action-header-opp', 'player', 'defense', 4, [
        refPoint(0, -6.8, -4.6),
        refPoint(2.0, -2.0, -4.8),
        refPoint(3.0, 0.4, -5.0),
        refPoint(3.5, 1.4, -5.0),
        refPoint(4.6, 3.1, -5.0),
        refPoint(12, 5.2, -5.0),
      ]),
      actor('demo-action-gk-low', 'player', 'defense', 1, [
        refPoint(0, 21.2, -7.6),
        refPoint(4.8, 21.2, -7.5),
        refPoint(5.6, 21.0, -7.4),
        refPoint(6.4, 20.8, -7.3),
        refPoint(7.6, 20.6, -7.2),
        refPoint(12, 20.6, -7.2),
      ], true),
      actor('demo-action-gk-high', 'player', 'defense', 13, [
        refPoint(0, 29.4, -2.9),
        refPoint(7.2, 29.4, -2.85),
        refPoint(7.8, 29.2, -2.85),
        refPoint(8.5, 29.0, -2.85),
        refPoint(9.8, 28.8, -2.85),
        refPoint(12, 28.8, -2.85),
      ], true),
      actor('demo-action-ball', 'ball', 'ball', 0, [
        refPoint(0, -16, -12),
        refPoint(2.0, -4, -12, {
          flight: true,
          arcHeight: Number((4.3 * heightScale).toFixed(2)),
        }),
        refPoint(4.0, 6, -1),
        refPoint(5.4, 16, -6, {
          flight: true,
          arcHeight: Number((0.75 * heightScale).toFixed(2)),
        }),
        refPoint(7.4, 26, -6, {
          flight: true,
          arcHeight: Number((4.3 * heightScale).toFixed(2)),
        }),
        refPoint(9.6, 32, -4),
        refPoint(12, 38, -4),
      ]),
    ],
    actionCues: [
      {
        id: 'cue-demo-slide-right',
        kind: 'slide-tackle',
        actorId: 'demo-action-slide',
        foot: 'right',
        startTime: 1.0,
        contactTime: 2.0,
        endTime: 3.8,
      },
      {
        id: 'cue-demo-header-contest',
        kind: 'header-contest',
        actorId: 'demo-action-header',
        partnerId: 'demo-action-header-opp',
        headerTouchId: 'demo-action-header',
        startTime: 2.0,
        contactTime: 3.0,
        endTime: 4.6,
      },
      {
        id: 'cue-demo-gk-low-left',
        kind: 'goalkeeper-dive',
        actorId: 'demo-action-gk-low',
        side: 'left',
        heightLevel: 'low',
        startTime: 5.2,
        contactTime: 6.4,
        endTime: 7.5,
      },
      {
        id: 'cue-demo-gk-high-right',
        kind: 'goalkeeper-dive',
        actorId: 'demo-action-gk-high',
        side: 'right',
        heightLevel: 'high',
        startTime: 7.5,
        contactTime: 8.5,
        endTime: 9.8,
      },
    ],
  };
  return normalizeTacticScenario(scenario, { strictActionCues: true });
}

function normalizeNumber(value: unknown, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(99, Math.max(1, Math.round(number)));
}

function normalizeActor(raw: unknown, mode: LawMode, duration: number, index: number): TacticActor | null {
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
  const sortedWaypoints = sortWaypoints(waypoints);
  if (kind === 'ball') {
    for (let i = 0; i < sortedWaypoints.length; i += 1) {
      const wp = sortedWaypoints[i];
      if (!wp.flight) {
        delete wp.flight;
        delete wp.arcHeight;
        continue;
      }
      if (i >= sortedWaypoints.length - 1) {
        delete wp.flight;
        delete wp.arcHeight;
        continue;
      }
      const h0 = waypointHeight(wp);
      const h1 = waypointHeight(sortedWaypoints[i + 1]);
      const minArc = Math.min(TACTIC_LIMITS.maxBallHeight, Math.max(h0, h1) + 0.2);
      const fallbackArc = defaultFlightArcHeight(mode, wp, sortedWaypoints[i + 1]);
      const rawArc = Number.isFinite(Number(wp.arcHeight)) ? Number(wp.arcHeight) : fallbackArc;
      wp.arcHeight = Number(Math.min(TACTIC_LIMITS.maxBallHeight, Math.max(minArc, rawArc)).toFixed(2));
    }
  }
  if (sortedWaypoints.length === 0) return null;
  return { id, kind, team, number, isGoalkeeper, waypoints: sortedWaypoints };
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
    const actor = normalizeActor(rawActor, mode, duration, actors.length);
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
  const cues = sanitizeActionCues(result, Array.isArray(value.actionCues) ? value.actionCues : [], {
    strict: options.strictActionCues === true,
  });
  if (cues.length > 0) result.actionCues = cues;
  if (typeof value.id === 'string' && value.id.trim()) result.id = value.id.trim().slice(0, 80);
  if (typeof value.updatedAt === 'string' && value.updatedAt.trim()) result.updatedAt = value.updatedAt;
  return result;
}

export function serializeTacticScenario(scenario: TacticScenario): string {
  return JSON.stringify(normalizeTacticScenario(scenario, { strictActionCues: true }), null, 2);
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


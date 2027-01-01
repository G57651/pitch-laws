import type { LawMode } from './types';

export const TACTIC_SCHEMA_VERSION = 1 as const;
export const TACTIC_DRAFT_STORAGE_KEY = 'pitchlaws:tactics:draft-v1';

export const TACTIC_LIMITS = {
  maxActors: 32,
  maxWaypointsPerActor: 40,
  minDuration: 2,
  maxDuration: 60,
  maxTitleLength: 80,
  maxNoteLength: 300,
  maxCloudDataLength: 200_000,
} as const;

export type TacticTeam = 'attack' | 'defense' | 'ball';
export type TacticActorKind = 'player' | 'ball';

export interface TacticPoint {
  x: number;
  y: number;
}

export interface TacticWaypoint extends TacticPoint {
  t: number;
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

export interface TacticScenario {
  schemaVersion: typeof TACTIC_SCHEMA_VERSION;
  id?: string;
  title: string;
  note: string;
  mode: LawMode;
  duration: number;
  actors: TacticActor[];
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
  const waypoints = actor.waypoints.filter((item) => Math.abs(item.t - t) > WAYPOINT_TIME_TOLERANCE);
  waypoints.push({ t, x: clamped.x, y: clamped.y });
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
  return {
    ...scenario,
    duration: nextDuration,
    actors: scenario.actors.map((actor) => ({
      ...actor,
      waypoints: dedupeWaypoints(
        actor.waypoints.map((waypoint) => ({ ...waypoint, t: clampTacticTime(waypoint.t, nextDuration) })),
      ),
    })),
  };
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
  return {
    ...scenario,
    actors: scenario.actors.map((actor) =>
      actor.id === actorId && actor.kind === 'player'
        ? { ...actor, isGoalkeeper }
        : actor,
    ),
  };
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
  return { ...scenario, actors: scenario.actors.filter((actor) => actor.id !== actorId) };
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
      return { t: waypoint.t, x: point.x, y: point.y };
    }),
  }));
  return { ...scenario, mode, actors };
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
    const duplicateIndex = waypoints.findIndex((existing) => Math.abs(existing.t - time) <= WAYPOINT_TIME_TOLERANCE);
    if (duplicateIndex >= 0) waypoints[duplicateIndex] = { t: time, ...point };
    else waypoints.push({ t: time, ...point });
  }
  if (waypoints.length === 0) return null;
  return { id, kind, team, number, isGoalkeeper, waypoints: sortWaypoints(waypoints) };
}

export function normalizeTacticScenario(input: unknown): TacticScenario {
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
  if (typeof value.id === 'string' && value.id.trim()) result.id = value.id.trim().slice(0, 80);
  if (typeof value.updatedAt === 'string' && value.updatedAt.trim()) result.updatedAt = value.updatedAt;
  return result;
}

export function serializeTacticScenario(scenario: TacticScenario): string {
  return JSON.stringify(normalizeTacticScenario(scenario), null, 2);
}

export function parseTacticScenarioJson(text: string): TacticScenario {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('无法读取该文件：不是有效的 JSON 文件');
  }
  return normalizeTacticScenario(parsed);
}

export function formatTacticTime(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const whole = Math.floor(safe);
  const tenths = Math.floor((safe - whole) * 10);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}.${tenths}`;
}


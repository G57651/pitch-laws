import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CircleDot,
  CloudUpload,
  Download,
  Hand,
  History,
  ListPlus,
  LogIn,
  MousePointer2,
  Pause,
  Play,
  RotateCcw,
  Shield,
  SkipBack,
  Swords,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './AuthProvider';
import TacticsCanvas, { type TacticsFocusRequest, type TacticsTool } from './TacticsCanvas';
import type { CueContactReport } from '@/lib/action-contact';
import { BackendBadge, DemoStrip } from './ui';
import { backendMode } from '@/lib/backend';
import {
  TACTIC_DRAFT_STORAGE_KEY,
  TACTIC_LIMITS,
  actionCueKindLabel,
  actionMarkerShortLabel,
  actorPointAt,
  addPlayerAt,
  createActionDemoScenario,
  createEmptyScenario,
  createSampleScenario,
  defaultFlightArcHeight,
  formatTacticTime,
  moveWaypoint,
  normalizeTacticScenario,
  parseTacticScenarioJson,
  ballGroundRollBlockReason,
  computeActionMarkerLayout,
  describeDraftSaveError,
  placeBallAt,
  previewDurationChangeCues,
  previewRemoveActorCues,
  removeActionCue,
  removeActor,
  removeWaypoint,
  rescaleScenario,
  resetActorPath,
  serializeTacticScenario,
  setActorGoalkeeper,
  setBallSegmentFlight,
  setBallWaypointHeight,
  setScenarioDuration,
  summarizeAffectedCues,
  tacticTeamColor,
  updateActorAtTime,
  upsertActionCue,
  upsertWaypoint,
  validateScenarioInvariants,
  waypointHeight,
  writeScenarioDraftToStorage,
  type StoredTacticScenario,
  type TacticActionCue,
  type TacticActionKind,
  type TacticActor,
  type TacticDiveHeightLevel,
  type TacticDiveSide,
  type TacticPoint,
  type TacticScenario,
  type TacticSlideFoot,
} from '@/lib/tactics';
import {
  createCloudTactic,
  deleteCloudTactic,
  listCloudTactics,
  updateCloudTactic,
} from '@/lib/tactics-backend';

type NoticeType = 'success' | 'error' | 'info';

interface Notice {
  type: NoticeType;
  text: string;
}

const TOOL_OPTIONS: Array<{
  id: TacticsTool;
  label: string;
  compactLabel: string;
  icon: typeof MousePointer2;
}> = [
  { id: 'select', label: '选择 / 移动', compactLabel: '移动', icon: MousePointer2 },
  { id: 'add-attack', label: '添加进攻球员', compactLabel: '进攻', icon: Swords },
  { id: 'add-defense', label: '添加防守球员', compactLabel: '防守', icon: Shield },
  { id: 'add-goalkeeper', label: '添加守门员', compactLabel: '门将', icon: Hand },
  { id: 'add-ball', label: '添加 / 移动足球', compactLabel: '足球', icon: CircleDot },
];

const SPEEDS = [0.5, 1, 1.5, 2] as const;

function noticeClass(type: NoticeType): string {
  if (type === 'success') return 'notice-success';
  if (type === 'error') return 'notice-error';
  return 'notice-info';
}

function safeFileTitle(title: string): string {
  return (title.trim() || 'tactics-demo').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 48);
}

function actorName(actor: TacticActor): string {
  if (actor.kind === 'ball') return '足球';
  const teamLabel = actor.team === 'attack' ? '进攻' : '防守';
  return actor.isGoalkeeper ? `${teamLabel}门将 ${actor.number} 号` : `${teamLabel} ${actor.number} 号`;
}

interface ActionNumberFieldProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  label: string;
  ariaLabel: string;
  /** 返回最终保存的规范数值、true（接受传入值）或 false（拒绝并回滚显示为当前规范值）。 */
  onCommit: (next: number) => boolean | number;
  id?: string;
}

function ActionNumberField({ value, min, max, step = 0.1, label, ariaLabel, onCommit, id }: ActionNumberFieldProps) {
  const format = (v: number) => String(Number(v.toFixed(2)));
  const [draft, setDraft] = useState(() => format(value));
  useEffect(() => setDraft(format(value)), [value]);

  const commit = () => {
    const trimmed = draft.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isFinite(parsed)) {
      setDraft(format(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    const result = onCommit(clamped);
    // 始终回显领域最终保存的规范值（包括领域强制修正后与旧值相同的场景）。
    if (typeof result === 'number' && Number.isFinite(result)) setDraft(format(result));
    else if (result === true) setDraft(format(clamped));
    else setDraft(format(value));
  };

  return (
    <label className="flex min-w-0 flex-col gap-1 text-[11px] text-muted" htmlFor={id}>
      <span className="truncate">{label}</span>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        className="input !h-9 w-full min-w-0 !px-2 text-[12.5px] text-ink"
        value={draft}
        min={min}
        max={max}
        step={step}
        aria-label={ariaLabel}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') setDraft(format(value));
        }}
      />
    </label>
  );
}

interface PendingConfirmMeta {
  scope: 'duration' | 'actor';
  title: string;
  detail: string;
  summary: string;
  confirmLabel: string;
  testId: string;
  confirmTestId: string;
  cancelTestId: string;
}

function InlineDestructiveConfirm({
  meta,
  onConfirm,
  onCancel,
}: {
  meta: PendingConfirmMeta;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="mt-2 rounded-xl border border-[#e7b765] bg-[#fff7e5] p-2.5 text-[12px] leading-relaxed text-[#6d4410]"
      data-testid={meta.testId}
      role="alertdialog"
      aria-label={meta.title}
    >
      <strong className="block text-[12.5px] text-[#7a3b0c]">{meta.title}</strong>
      <p className="mt-1">{meta.detail}</p>
      <p className="mt-1 font-semibold text-[#8b2e1c]">将受影响移除：{meta.summary}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="inline-flex h-9 items-center rounded-lg bg-[#a52f27] px-3 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#8c251e]"
          data-testid={meta.confirmTestId}
          onClick={onConfirm}
        >
          {meta.confirmLabel}
        </button>
        <button
          type="button"
          className="inline-flex h-9 items-center rounded-lg border border-[#d8b574] bg-white px-3 text-[12.5px] font-semibold text-ink transition-colors hover:bg-mist"
          data-testid={meta.cancelTestId}
          onClick={onCancel}
        >
          取消（保持原场景不变）
        </button>
      </div>
    </div>
  );
}

function contactPointSemanticLabel(cue: TacticActionCue): string {
  if (cue.kind === 'slide-tackle') return cue.foot === 'left' ? '左脚背中点' : '右脚背中点';
  if (cue.kind === 'header-contest') return '指定触球者前额';
  return '双手掌心扑救区';
}

const DIVE_BUTTONS: Array<{ label: string; side: TacticDiveSide; heightLevel: TacticDiveHeightLevel }> = [
  { label: '左上', side: 'left', heightLevel: 'high' },
  { label: '左中/平', side: 'left', heightLevel: 'mid' },
  { label: '左下', side: 'left', heightLevel: 'low' },
  { label: '右上', side: 'right', heightLevel: 'high' },
  { label: '右中/平', side: 'right', heightLevel: 'mid' },
  { label: '右下', side: 'right', heightLevel: 'low' },
];

function TacticsWorkspace() {
  const { user, loading: authLoading } = useAuth();
  const [scenario, setScenario] = useState<TacticScenario>(() => createSampleScenario('11'));
  const [hydrated, setHydrated] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(true);
  const [tool, setTool] = useState<TacticsTool>('select');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedBallSegmentIndex, setSelectedBallSegmentIndex] = useState(0);
  const [selectedBallWaypointIndex, setSelectedBallWaypointIndex] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [localSavedAt, setLocalSavedAt] = useState<Date | null>(null);
  const [currentSavedId, setCurrentSavedId] = useState<string | null>(null);
  const [cloudList, setCloudList] = useState<StoredTacticScenario[]>([]);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudListBusy, setCloudListBusy] = useState(false);
  const [focusRequest, setFocusRequest] = useState<TacticsFocusRequest | null>(null);
  const [contactReports, setContactReports] = useState<CueContactReport[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmMeta | null>(null);
  const pendingActionRef = useRef<(() => void) | null>(null);
  const focusSeqRef = useRef(0);
  const markerTrackRef = useRef<HTMLDivElement>(null);
  const [markerTrackWidth, setMarkerTrackWidth] = useState(560);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previousUserIdRef = useRef<string | null>(null);

  const selectedActor = useMemo(
    () => scenario.actors.find((actor) => actor.id === selectedId) ?? null,
    [scenario.actors, selectedId],
  );

  useEffect(() => {
    let initial = createSampleScenario('11');
    try {
      const raw = window.localStorage.getItem(TACTIC_DRAFT_STORAGE_KEY);
      if (raw) initial = parseTacticScenarioJson(raw);
    } catch {
      setNotice({ type: 'info', text: '本机草稿无法读取，已载入示例场景。' });
    }
    setScenario(initial);
    setSelectedId(initial.actors[0]?.id ?? null);
    setCurrentSavedId(initial.id ?? null);
    setHydrated(true);
  }, []);

  useEffect(() => {
    const el = markerTrackRef.current;
    if (!el) return;
    const update = () => {
      const width = el.clientWidth || 560;
      setMarkerTrackWidth((prev) => (Math.abs(prev - width) > 0.5 ? width : prev));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const timer = window.setTimeout(() => {
      try {
        writeScenarioDraftToStorage(window.localStorage, TACTIC_DRAFT_STORAGE_KEY, scenario);
        setLocalSavedAt(new Date());
        setNotice((previous) =>
          previous && previous.type === 'error' && previous.text.includes('本机草稿') ? null : previous,
        );
      } catch (error) {
        // 区分领域数据不合法与真实浏览器存储失败；场景状态完全不变。
        setNotice({ type: 'error', text: describeDraftSaveError(error) });
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [hydrated, scenario]);

  useEffect(() => {
    const root = document.documentElement;
    const previous = root.getAttribute('data-mode');
    root.setAttribute('data-mode', scenario.mode);
    return () => {
      if (previous) root.setAttribute('data-mode', previous);
      else root.removeAttribute('data-mode');
    };
  }, [scenario.mode]);

  useEffect(() => {
    const userId = user?.id ?? null;
    if (previousUserIdRef.current && previousUserIdRef.current !== userId) {
      setCurrentSavedId(null);
    }
    previousUserIdRef.current = userId;
    if (!userId) {
      setCloudList([]);
      return;
    }
    let alive = true;
    setCloudListBusy(true);
    void listCloudTactics(userId)
      .then((items) => {
        if (alive) setCloudList(items);
      })
      .catch((error: unknown) => {
        if (alive) {
          setNotice({
            type: 'error',
            text: error instanceof Error ? error.message : '读取云端演示失败，请稍后重试。',
          });
        }
      })
      .finally(() => {
        if (alive) setCloudListBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [user?.id, user]);

  useEffect(() => {
    if (!playing) return;
    let frameId = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const delta = Math.min((now - last) / 1000, 0.1);
      last = now;
      setCurrentTime((previous) => {
        let next = previous + delta * speed;
        if (next >= scenario.duration) {
          if (loop) return next % scenario.duration;
          return scenario.duration;
        }
        return next;
      });
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [playing, speed, loop, scenario.duration]);

  useEffect(() => {
    if (playing && !loop && currentTime >= scenario.duration - 0.001) setPlaying(false);
  }, [playing, loop, currentTime, scenario.duration]);

  const showNotice = (type: NoticeType, text: string) => setNotice({ type, text });

  const clearDestructiveConfirm = () => {
    pendingActionRef.current = null;
    setPendingConfirm(null);
  };

  const stageDestructiveConfirm = (meta: PendingConfirmMeta, apply: () => void) => {
    pendingActionRef.current = apply;
    setPendingConfirm(meta);
  };

  const confirmStagedAction = () => {
    const fn = pendingActionRef.current;
    clearDestructiveConfirm();
    fn?.();
  };

  const triggerFocusRegion = (points: Array<{ x: number; y: number }>, margin = 1.5) => {
    if (points.length === 0) return;
    const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
    const cz = points.reduce((sum, p) => sum + p.y, 0) / points.length;
    const maxSpread = Math.max(...points.map((p) => Math.hypot(p.x - cx, p.y - cz)), 0);
    focusSeqRef.current += 1;
    setFocusRequest({
      x: Number(cx.toFixed(2)),
      z: Number(cz.toFixed(2)),
      radius: Number(Math.max(2.6, maxSpread + margin).toFixed(2)),
      seq: focusSeqRef.current,
    });
  };

  const focusCueRegion = (cue: TacticActionCue, atTime: number) => {
    const ids = [cue.actorId, ...(cue.partnerId ? [cue.partnerId] : [])];
    const pts: Array<{ x: number; y: number }> = [];
    for (const id of ids) {
      const actor = scenario.actors.find((item) => item.id === id);
      const pt = actor ? actorPointAt(actor, atTime) : null;
      if (pt) pts.push(pt);
    }
    const ball = scenario.actors.find((a) => a.kind === 'ball');
    const bp = ball ? actorPointAt(ball, atTime) : null;
    if (bp) {
      const avgX = pts.reduce((sum, p) => sum + p.x, 0) / Math.max(1, pts.length);
      const avgY = pts.reduce((sum, p) => sum + p.y, 0) / Math.max(1, pts.length);
      if (Math.hypot(bp.x - avgX, bp.y - avgY) <= 7) pts.push(bp);
    }
    triggerFocusRegion(pts, 1.35);
  };

  const switchMode = (mode: TacticScenario['mode']) => {
    if (mode === scenario.mode) return;
    // 切换赛制前预检候选场景的所有领域不变量（尤其双人争顶最小间距）；失败时原子阻止，原场景不变。
    const candidate = rescaleScenario(scenario, mode);
    const invariantIssue = validateScenarioInvariants(candidate);
    if (invariantIssue) {
      const targetLabel = mode === 'futsal' ? '五人制' : '十一人制';
      showNotice(
        'error',
        `无法切换到${targetLabel}：${invariantIssue}。当前演示保持原样未改动；请先在当前赛制下拉开相关争顶球员间距或调整动作后再切换。`,
      );
      return;
    }
    setPlaying(false);
    setCurrentTime(0);
    clearDestructiveConfirm();
    setScenario(candidate);
    setFocusRequest(null);
    showNotice('info', `已切换到${mode === 'futsal' ? '五人制' : '十一人制'}，场上站位已按新场地比例缩放。`);
  };

  const handleSelectActor = (id: string | null) => {
    setSelectedId(id);
    if (id) setTool('select');
  };

  const applyPositionScenarioIfValid = (nextScenario: TacticScenario, successText?: string): boolean => {
    const issue = validateScenarioInvariants(nextScenario);
    if (issue) {
      showNotice('error', `${issue}。本次移动未写入场景，已保持移动前合法位置。`);
      return false;
    }
    setScenario(nextScenario);
    if (successText) showNotice('success', successText);
    return true;
  };

  const handleMoveActor = (id: string, point: TacticPoint) => {
    setPlaying(false);
    const nextScenario = updateActorAtTime(scenario, id, point, currentTime);
    applyPositionScenarioIfValid(nextScenario);
  };

  const handleMoveWaypoint = (id: string, time: number, point: TacticPoint) => {
    setPlaying(false);
    const nextScenario: TacticScenario = {
      ...scenario,
      actors: scenario.actors.map((actor) =>
        actor.id === id ? moveWaypoint(actor, time, point, scenario.mode) : actor,
      ),
    };
    applyPositionScenarioIfValid(nextScenario, `已调整 ${formatTacticTime(time)} 的轨迹位置。`);
  };

  const handleAddAt = (nextTool: Exclude<TacticsTool, 'select'>, point: TacticPoint) => {
    setPlaying(false);
    if (nextTool === 'add-ball') {
      const result = placeBallAt(scenario, point, currentTime);
      setScenario(result.scenario);
      setSelectedId(result.actor.id);
      setTool('select');
      showNotice('info', '足球已放置在球场上；拖动对象可以在当前时间记录新位置。');
      return;
    }
    const isGoalkeeper = nextTool === 'add-goalkeeper';
    const team = nextTool === 'add-attack' ? 'attack' : 'defense';
    const result = addPlayerAt(scenario, team, point, currentTime, isGoalkeeper);
    if (!result.actor) {
      showNotice('error', `场上对象已达到上限（最多 ${TACTIC_LIMITS.maxActors} 个），请先删除不需要的对象。`);
      return;
    }
    setScenario(result.scenario);
    setSelectedId(result.actor.id);
    setTool('select');
    showNotice(
      'info',
      isGoalkeeper
        ? `已添加防守门将 ${result.actor.number} 号（专属紫色球衣配色、门将手套与球袜）；可在右侧角色栏调整其球员身份。`
        : `已添加${team === 'attack' ? '进攻' : '防守'} ${result.actor.number} 号。可直接拖动球员调整站位，再次选择工具可继续添加。`,
    );
  };

  const handleGoalkeeperToggle = (isGoalkeeper: boolean) => {
    if (!selectedActor || selectedActor.kind !== 'player') return;
    const targetId = selectedActor.id;
    const targetLabel = actorName(selectedActor);
    const next = setActorGoalkeeper(scenario, targetId, isGoalkeeper);
    const afterIds = new Set((next.actionCues ?? []).map((c) => c.id));
    const removedCues = (scenario.actionCues ?? []).filter((c) => !afterIds.has(c.id));
    const applyToggle = () => {
      setScenario(next);
      showNotice(
        'info',
        isGoalkeeper
          ? `已将 ${targetLabel} 设为守门员：固定专属紫色门将球衣配色、门将手套与球袜，队伍归属和轨迹保持不变${removedCues.length ? `；已一并移除 ${removedCues.length} 个不符合角色约束的动作` : ''}。`
          : `已将 ${targetLabel} 恢复为场上球员身份${removedCues.length ? `；已一并移除 ${removedCues.length} 个关联动作` : ''}。`,
      );
    };
    if (removedCues.length > 0) {
      stageDestructiveConfirm(
        {
          scope: 'actor',
          title: `切换角色将连带移除 ${removedCues.length} 个动作片段`,
          detail: '切换「守门员 / 场上球员」会使角色不符的既有动作失效。取消不会修改场景或本机草稿。',
          summary: summarizeAffectedCues(removedCues),
          confirmLabel: `确认切换并移除 ${removedCues.length} 个动作`,
          testId: 'actor-destructive-confirm',
          confirmTestId: 'confirm-actor-destructive',
          cancelTestId: 'cancel-actor-destructive',
        },
        applyToggle,
      );
      return;
    }
    applyToggle();
  };

  const commitCue = (cue: TacticActionCue, replaceId: string, successText?: string): TacticActionCue | null => {
    const result = upsertActionCue(scenario, cue, replaceId);
    if (result.error || !result.scenario.actionCues) {
      showNotice('error', result.error ?? '动作参数不合法');
      return null;
    }
    setScenario(result.scenario);
    if (successText) showNotice('success', successText);
    return result.scenario.actionCues.find((c) => c.id === replaceId || c.id === cue.id) ?? result.scenario.actionCues[result.scenario.actionCues.length - 1] ?? null;
  };

  const handleAddActionCue = (kind: TacticActionKind) => {
    if (!selectedActor || selectedActor.kind !== 'player') return;
    const defaultSpan = kind === 'slide-tackle' ? 2.4 : kind === 'header-contest' ? 2.2 : 2.3;
    const duration = Math.min(defaultSpan, scenario.duration - 0.4);
    if (duration < TACTIC_LIMITS.minActionDuration) {
      showNotice('error', '当前演示时长不足以容纳新动作，请先增加演示时长。');
      return;
    }
    const start = Math.min(Math.max(0, currentTime), Math.max(0, scenario.duration - duration));
    const ratio = kind === 'header-contest' ? 0.42 : 0.45;
    const cue: TacticActionCue = {
      id: '',
      kind,
      actorId: selectedActor.id,
      startTime: Number(start.toFixed(2)),
      contactTime: Number((start + duration * ratio).toFixed(2)),
      endTime: Number((start + duration).toFixed(2)),
    };
    if (kind === 'slide-tackle') cue.foot = 'right';
    if (kind === 'goalkeeper-dive') {
      cue.side = 'left';
      cue.heightLevel = 'mid';
    }
    if (kind === 'header-contest') cue.headerTouchId = selectedActor.id;
    const result = upsertActionCue(scenario, cue);
    if (result.error) {
      showNotice('error', `${result.error}。请先在时间轴或动作列表中调整开始时间后再添加。`);
      return;
    }
    setScenario(result.scenario);
    showNotice('success', `已为${actorName(selectedActor)}添加「${actionCueKindLabel(cue)}」；接触时刻与方向可在下方继续编辑。`);
  };

  const handleEditCueTiming = (cue: TacticActionCue, field: 'start' | 'duration' | 'contact', nextValue: number): boolean | number => {
    const span = cue.endTime - cue.startTime;
    let startTime = cue.startTime;
    let contactTime = cue.contactTime;
    let endTime = cue.endTime;
    if (field === 'start') {
      const delta = nextValue - cue.startTime;
      startTime = nextValue;
      contactTime = cue.contactTime + delta;
      endTime = nextValue + span;
    } else if (field === 'duration') {
      endTime = startTime + nextValue;
      // 保持接触点位于段内合理比例：若原接触比例超出新时长则收回段内。
      const ratio = span > 0 ? (cue.contactTime - cue.startTime) / span : 0.45;
      contactTime = startTime + nextValue * Math.min(0.88, Math.max(0.12, ratio));
      contactTime = Number(contactTime.toFixed(2));
      endTime = Number(endTime.toFixed(2));
    } else {
      contactTime = nextValue;
    }
    const edited: TacticActionCue = {
      ...cue,
      startTime: Number(startTime.toFixed(2)),
      contactTime: Number(contactTime.toFixed(2)),
      endTime: Number(endTime.toFixed(2)),
    };
    const saved = commitCue(edited, cue.id);
    if (!saved) return false;
    const canonical = field === 'start'
      ? saved.startTime
      : field === 'duration'
        ? Number((saved.endTime - saved.startTime).toFixed(2))
        : saved.contactTime;
    if (Math.abs(canonical - Number(nextValue.toFixed(2))) > 0.005) {
      showNotice('info', `该时间参数已自动规范为 ${canonical.toFixed(2)}s（需满足 0 ≤ 开始 < 接触 < 结束 ≤ 总时长，且动作时长在 ${TACTIC_LIMITS.minActionDuration}–${TACTIC_LIMITS.maxActionDuration}s 内）。`);
    }
    return canonical;
  };

  const handleEditCueVariant = (cue: TacticActionCue, patch: Partial<TacticActionCue>, labelText?: string): boolean => {
    const next: TacticActionCue = { ...cue, ...patch };
    if (patch.partnerId === undefined && 'partnerId' in patch) delete next.partnerId;
    if (!next.partnerId && next.kind === 'header-contest') next.headerTouchId = next.actorId;
    return commitCue(next, cue.id, labelText) !== null;
  };

  const handleDeleteCue = (cue: TacticActionCue) => {
    setScenario((previous) => removeActionCue(previous, cue.id));
    showNotice('success', `已删除动作片段「${actionCueKindLabel(cue)}」（${cue.startTime.toFixed(2)}–${cue.endTime.toFixed(2)}s）。`);
  };

  const handleBallSegmentFlight = (segmentIndex: number, flight: boolean) => {
    if (!selectedActor || selectedActor.kind !== 'ball') return;
    if (!flight) {
      const reason = ballGroundRollBlockReason(scenario, selectedActor.id, segmentIndex);
      if (reason) {
        showNotice('error', `${reason}。本次未切换段类型（地面滚动段必须真正贴地）。`);
        return;
      }
    }
    const next = setBallSegmentFlight(scenario, selectedActor.id, segmentIndex, flight);
    setScenario(next);
    showNotice(
      'info',
      flight
        ? `已将第 ${segmentIndex + 1} 段球路设为空中飞行段（高度为物理米，与球门高度同尺度），并按距离生成默认弧顶高度；可在下方调节。`
        : `已将第 ${segmentIndex + 1} 段球路设为地面滚动段（两端离地 0m，全程贴地纯滚动）。`,
    );
  };

  const handleBallSegmentArcHeight = (segmentIndex: number, arcHeight: number): number => {
    if (!selectedActor || selectedActor.kind !== 'ball') return arcHeight;
    const ballId = selectedActor.id;
    const next = setBallSegmentFlight(scenario, ballId, segmentIndex, true, arcHeight);
    setScenario(next);
    const ballAfter = next.actors.find((a) => a.id === ballId && a.kind === 'ball');
    const sortedWps = ballAfter ? [...ballAfter.waypoints].sort((a, b) => a.t - b.t) : [];
    const savedArc = sortedWps[segmentIndex]?.arcHeight ?? arcHeight;
    if (Math.abs(savedArc - arcHeight) > 0.004) {
      const from = sortedWps[segmentIndex];
      const to = sortedWps[segmentIndex + 1];
      const minAllowed = from && to ? Math.max(waypointHeight(from), waypointHeight(to)) + 0.2 : 0.2;
      showNotice(
        'info',
        `弧顶高度已自动调整为 ${savedArc.toFixed(2)} m：该段两端离地高度为 ${(from ? waypointHeight(from) : 0).toFixed(2)} / ${(to ? waypointHeight(to) : 0).toFixed(2)} m，弧顶至少需达到 ${minAllowed.toFixed(2)} m（输入 ${arcHeight.toFixed(2)} m 过低，已当场回显规范值）。`,
      );
    }
    return savedArc;
  };

  const handleBallWaypointHeight = (waypointTime: number, height: number): number => {
    if (!selectedActor || selectedActor.kind !== 'ball') return height;
    const ballId = selectedActor.id;
    const prevBall = scenario.actors.find((a) => a.id === ballId && a.kind === 'ball');
    const prevWps = prevBall ? [...prevBall.waypoints].sort((a, b) => a.t - b.t) : [];
    const next = setBallWaypointHeight(scenario, ballId, waypointTime, height);
    setScenario(next);
    const nextBall = next.actors.find((a) => a.id === ballId && a.kind === 'ball');
    const sortedWps = nextBall ? [...nextBall.waypoints].sort((a, b) => a.t - b.t) : [];
    const savedWp = sortedWps.find((w) => Math.abs(w.t - waypointTime) < 0.01);
    const savedHeight = savedWp ? waypointHeight(savedWp) : height;
    const autoFlightSegments: number[] = [];
    for (let i = 0; i < prevWps.length - 1; i += 1) {
      const wasGround = !prevWps[i].flight;
      const nowFlight = sortedWps[i]?.flight === true;
      if (wasGround && nowFlight && (Math.abs(prevWps[i].t - waypointTime) < 0.01 || Math.abs(prevWps[i + 1].t - waypointTime) < 0.01)) {
        autoFlightSegments.push(i + 1);
      }
    }
    if (Math.abs(savedHeight - height) > 0.004 || autoFlightSegments.length > 0) {
      showNotice(
        'info',
        autoFlightSegments.length > 0
          ? `关键帧离地高度已设为 ${savedHeight.toFixed(2)} m；由于相邻球路段端点离地不再为 0，第 ${autoFlightSegments.join('、')} 段已自动转为带弧顶的飞行/过渡段（不再属于贴地滚动段）。`
          : `离地高度已自动规范为 ${savedHeight.toFixed(2)} m（范围 0–${TACTIC_LIMITS.maxBallHeight} m）。`,
      );
    }
    return savedHeight;
  };

  const handleDeleteSelected = () => {
    if (!selectedActor) return;
    const target = selectedActor;
    const applyDelete = () => {
      setScenario((previous) => removeActor(previous, target.id));
      setSelectedId(null);
      setTool('select');
      showNotice('success', `已删除${actorName(target)}。`);
    };
    const preview = previewRemoveActorCues(scenario, target.id);
    if (preview.count > 0) {
      stageDestructiveConfirm(
        {
          scope: 'actor',
          title: `删除${actorName(target)}将连带移除 ${preview.count} 个动作片段`,
          detail: '该球员是动作的主执行者或争顶第二参与者。确认前不会删除对象或写入本机草稿；如想保留动作，请先调整搭档或轨迹后取消。',
          summary: preview.summary,
          confirmLabel: `确认删除对象并移除 ${preview.count} 个动作`,
          testId: 'actor-destructive-confirm',
          confirmTestId: 'confirm-actor-destructive',
          cancelTestId: 'cancel-actor-destructive',
        },
        () => {
          setScenario((previous) => removeActor(previous, target.id));
          setSelectedId(null);
          setTool('select');
          showNotice('success', `已删除${actorName(target)}，并一并移除 ${preview.count} 个关联动作（${preview.summary}）。`);
        },
      );
      return;
    }
    applyDelete();
  };

  const handleResetPath = () => {
    if (!selectedActor) return;
    const nextScenario: TacticScenario = {
      ...scenario,
      actors: scenario.actors.map((actor) =>
        actor.id === selectedActor.id
          ? resetActorPath(actor, currentTime, scenario.duration)
          : actor,
      ),
    };
    applyPositionScenarioIfValid(nextScenario, '已清除该对象的其他关键帧，只保留当前时刻的位置。');
  };

  const handleAddKeyframe = () => {
    if (!selectedActor) return;
    const point = actorPointAt(selectedActor, currentTime);
    if (!point) return;
    setPlaying(false);
    setScenario((previous) => ({
      ...previous,
      actors: previous.actors.map((actor) =>
        actor.id === selectedActor.id
          ? upsertWaypoint(actor, currentTime, point, previous.mode, previous.duration)
          : actor,
      ),
    }));
    showNotice('success', `已在 ${formatTacticTime(currentTime)} 记录${actorName(selectedActor)}的位置。`);
  };

  const handleDeleteWaypoint = (time: number) => {
    if (!selectedActor) return;
    if (selectedActor.waypoints.length <= 1) {
      showNotice('error', '至少需要保留一个关键帧，不能删除最后一个位置。');
      return;
    }
    setPlaying(false);
    setScenario((previous) => ({
      ...previous,
      actors: previous.actors.map((actor) =>
        actor.id === selectedActor.id ? removeWaypoint(actor, time, previous.mode) : actor,
      ),
    }));
  };

  const handleJumpToWaypoint = (time: number) => {
    setPlaying(false);
    setCurrentTime(time);
  };

  const handleNumberChange = (value: string) => {
    if (!selectedActor || selectedActor.kind !== 'player') return;
    const number = Number(value);
    if (!Number.isFinite(number)) return;
    const safe = Math.min(99, Math.max(1, Math.round(number)));
    setScenario((previous) => ({
      ...previous,
      actors: previous.actors.map((actor) =>
        actor.id === selectedActor.id ? { ...actor, number: safe } : actor,
      ),
    }));
  };

  const handleScrub = (value: number) => {
    setPlaying(false);
    setCurrentTime(Math.min(scenario.duration, Math.max(0, value)));
  };

  const togglePlay = () => {
    if (currentTime >= scenario.duration - 0.001) setCurrentTime(0);
    setPlaying((value) => !value);
  };

  const handleDurationChange = (nextRaw: number): boolean | number => {
    if (!Number.isFinite(nextRaw)) return scenario.duration;
    const nextDuration = Math.min(
      TACTIC_LIMITS.maxDuration,
      Math.max(TACTIC_LIMITS.minDuration, Math.round(nextRaw * 10) / 10),
    );
    if (nextDuration === scenario.duration) return scenario.duration;
    const applyDuration = () => {
      setScenario((previous) => setScenarioDuration(previous, nextDuration));
      setCurrentTime((time) => Math.min(time, nextDuration));
      setPlaying(false);
    };
    const preview = previewDurationChangeCues(scenario, nextDuration);
    if (preview.count > 0) {
      stageDestructiveConfirm(
        {
          scope: 'duration',
          title: `将演示时长从 ${scenario.duration}s 改为 ${nextDuration}s 会移除 ${preview.count} 个动作`,
          detail: '缩短时长会删除超出新时长区间的动作片段。取消时原场景、原时长与本机草稿完全不变；如需保留，请先调整动作结束时间或增大时长。',
          summary: preview.summary,
          confirmLabel: `确认改为 ${nextDuration}s 并移除 ${preview.count} 个动作`,
          testId: 'duration-destructive-confirm',
          confirmTestId: 'confirm-duration-change',
          cancelTestId: 'cancel-duration-change',
        },
        () => {
          applyDuration();
          showNotice('success', `已将演示时长改为 ${nextDuration}s，并移除 ${preview.count} 个超出时长的动作。`);
        },
      );
      return scenario.duration; // 立即回显当前已保存规范时长，等待用户明确确认/取消
    }
    applyDuration();
    return nextDuration;
  };

  const handleModeScenario = (kind: 'sample' | 'empty' | 'actions') => {
    const next =
      kind === 'sample'
        ? createSampleScenario(scenario.mode)
        : kind === 'actions'
          ? createActionDemoScenario(scenario.mode)
          : createEmptyScenario(scenario.mode);
    setPlaying(false);
    setCurrentTime(0);
    clearDestructiveConfirm();
    setScenario(next);
    setSelectedId(next.actors[0]?.id ?? null);
    setCurrentSavedId(null);
    setTool('select');
    if (kind === 'actions') {
      // 载入演示时自动聚焦主对抗区域（而非拉远的全场远景），桌面与手机均直接看清动作。
      const pts: Array<{ x: number; y: number }> = [];
      for (const actor of next.actors) {
        if (actor.kind !== 'player') continue;
        const pt = actorPointAt(actor, 2.4);
        if (pt) pts.push(pt);
      }
      triggerFocusRegion(pts, 2.2);
    } else {
      setFocusRequest(null);
    }
    showNotice(
      'info',
      kind === 'sample'
        ? '已载入示例场景。'
        : kind === 'actions'
          ? '已载入动作与空传演示（已聚焦主对抗区）：含右脚铲球、双人争顶、左下低扑与右上高扑，高度均为物理米；点击任一动作标记可跳到接触时刻并近距聚焦。'
          : '已新建空白场景。',
    );
  };

  const handleSaveCloud = async () => {
    if (!user) {
      showNotice('info', '请先登录，登录后可以把演示保存到云端；当前修改仍会自动保存在本机。');
      return;
    }
    setCloudBusy(true);
    try {
      // 本机与云端统一严格校验：先验证动作/球路不变量，不做宽松预清洗（防止静默删掉不合法动作再保存）。
      let strictValidated: TacticScenario;
      try {
        strictValidated = normalizeTacticScenario(scenario, { strictActionCues: true });
      } catch (validationError) {
        showNotice(
          'error',
          `动作或球路数据不合法，云端未保存（原场景保持不变）：${validationError instanceof Error ? validationError.message : '未知校验错误'}`,
        );
        return;
      }
      const saved = currentSavedId
        ? await updateCloudTactic(currentSavedId, strictValidated, user.id)
        : await createCloudTactic(strictValidated, user.id);
      setScenario(saved);
      setCurrentSavedId(saved.id);
      setCloudList((items) => [saved, ...items.filter((item) => item.id !== saved.id)]);
      showNotice('success', saved.mode === 'futsal' ? '已保存到云端（五人制）。' : '已保存到云端（十一人制）。');
    } catch (error) {
      const message = error instanceof Error ? error.message : '云端保存失败，请稍后重试。';
      if (currentSavedId && /不存在|无权修改/.test(message)) {
        setCurrentSavedId(null);
        showNotice('info', '原来的云端关联已失效，本机草稿已保留；请再次点击保存为新演示。');
      } else {
        showNotice('error', message);
      }
    } finally {
      setCloudBusy(false);
    }
  };

  const handleLoadCloud = (item: StoredTacticScenario) => {
    let loaded: TacticScenario;
    try {
      loaded = normalizeTacticScenario(item, { strictActionCues: true });
    } catch (error) {
      showNotice('error', `云端演示未通过严格校验，未载入（当前场景未改动）：${error instanceof Error ? error.message : '数据不合法'}`);
      return;
    }
    clearDestructiveConfirm();
    setPlaying(false);
    setCurrentTime(0);
    setScenario(loaded);
    setSelectedId(loaded.actors[0]?.id ?? null);
    setCurrentSavedId(item.id);
    setTool('select');
    showNotice('success', `已载入「${loaded.title}」。`);
  };

  const handleDeleteCloud = async (id: string) => {
    if (!user) return;
    if (!window.confirm('确定删除这个云端演示吗？本机草稿不会受影响。')) return;
    setCloudBusy(true);
    try {
      await deleteCloudTactic(id, user.id);
      setCloudList((items) => items.filter((item) => item.id !== id));
      if (currentSavedId === id) setCurrentSavedId(null);
      showNotice('success', '已删除云端演示。');
    } catch (error) {
      showNotice('error', error instanceof Error ? error.message : '删除失败，请稍后重试。');
    } finally {
      setCloudBusy(false);
    }
  };

  const handleExport = () => {
    try {
      const blob = new Blob([serializeTacticScenario(scenario)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${safeFileTitle(scenario.title)}.tactics.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showNotice('success', '已导出 JSON 文件。');
    } catch (error) {
      showNotice('error', `导出失败，数据未通过严格校验：${error instanceof Error ? error.message : '请检查动作与球路参数'}`);
    }
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const imported = parseTacticScenarioJson(text);
      setPlaying(false);
      setCurrentTime(0);
      clearDestructiveConfirm();
      setFocusRequest(null);
      setScenario({ ...imported, id: undefined });
      setSelectedId(imported.actors[0]?.id ?? null);
      setCurrentSavedId(null);
      setTool('select');
      showNotice('success', `已导入「${imported.title}」。确认无误后可保存到云端。`);
    } catch (error) {
      showNotice('error', error instanceof Error ? error.message : '导入失败：文件格式不正确。');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const playbackButtonClass =
    'inline-flex h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--theme-primary)] px-2.5 text-[12.5px] font-semibold text-cream transition-colors hover:bg-[var(--theme-primary-deep)] sm:px-3.5 sm:text-[13px]';
  const secondaryButtonClass =
    'inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-line bg-white px-2.5 text-[12.5px] font-medium text-ink transition-colors hover:bg-mist';
  const activeToolStyle = {
    background: 'var(--theme-primary)',
    borderColor: 'var(--theme-primary)',
    color: 'var(--color-cream)',
  };

  const relatedPlayerCues = selectedActor?.kind === 'player'
    ? (scenario.actionCues ?? []).filter((cue) => cue.actorId === selectedActor.id || cue.partnerId === selectedActor.id)
    : [];
  const contactReportMap = useMemo(() => new Map(contactReports.map((r) => [r.cueId, r])), [contactReports]);
  const markerLayout = useMemo(
    () => computeActionMarkerLayout(scenario.actionCues ?? [], scenario.duration, markerTrackWidth),
    [scenario.actionCues, scenario.duration, markerTrackWidth],
  );
  const ballWaypoints = selectedActor?.kind === 'ball' ? selectedActor.waypoints : [];
  const ballSegmentCount = Math.max(0, ballWaypoints.length - 1);
  const activeSegIndex = Math.min(Math.max(0, selectedBallSegmentIndex), Math.max(0, ballSegmentCount - 1));
  const activeSegFrom = ballWaypoints[activeSegIndex];
  const activeSegTo = ballWaypoints[activeSegIndex + 1];
  const activeWpIndex = Math.min(Math.max(0, selectedBallWaypointIndex), Math.max(0, ballWaypoints.length - 1));
  const activeHeightWp = ballWaypoints[activeWpIndex];

  return (
    <>
      <header className="hero-bg relative text-cream">
        <div className="shell py-5 sm:py-9 2xl:py-12">
          <nav className="flex items-center gap-2 text-[12.5px] text-cream/65" aria-label="面包屑">
            <a href="/" className="transition-colors hover:text-cream">首页</a>
            <span aria-hidden="true">/</span>
            <span className="text-cream/85">3D 战术演示</span>
          </nav>
          <div className="mt-4 flex flex-col gap-4 sm:mt-5 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-3xl">
              <p className="eyebrow text-cream/65">TACTICS LAB · 3D MATCH REPLAY</p>
              <h1 className="cn-title mt-2 text-[26px] leading-tight text-cream sm:text-[38px] 2xl:text-[44px]">3D 战术演示</h1>
              <p className="mt-2 max-w-2xl text-[13.5px] leading-relaxed text-cream/75 sm:text-[14.5px]">
                在可旋转的足球场沙盘上摆放进攻球员、防守球员、守门员与足球，记录每个对象的关键位置和运动轨迹，再用共享时间轴复现球场上的那一瞬间。
              </p>
            </div>
            <div
              role="tablist"
              aria-label="切换赛制"
              className="flex w-fit rounded-full border border-cream/15 bg-black/25 p-1"
            >
              {(['11', 'futsal'] as const).map((mode) => {
                const active = scenario.mode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => switchMode(mode)}
                    className={`h-9 rounded-full px-4 text-[13px] font-semibold transition-colors ${
                      active
                        ? mode === 'futsal'
                          ? 'bg-court-teal text-court-deep'
                          : 'bg-card-yellow text-forest-deep'
                        : 'text-cream/70 hover:text-cream'
                    }`}
                  >
                    {mode === '11' ? '十一人制' : '五人制'}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </header>

      <section className="shell py-4 sm:py-8">
        {backendMode === 'demo' && <DemoStrip className="mb-4" />}
        {notice && (
          <div className={`notice ${noticeClass(notice.type)} mb-4`} role="status">
            <div className="min-w-0 flex-1">{notice.text}</div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="shrink-0 rounded p-0.5 opacity-70 transition-opacity hover:opacity-100"
              aria-label="关闭提示"
            >
              <X size={15} />
            </button>
          </div>
        )}

        <div className="grid items-start gap-4 sm:gap-5 lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_390px] 2xl:grid-cols-[minmax(0,1fr)_440px]">
          <div className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-20 lg:z-10 lg:self-start">
            <div className="order-2 rounded-[22px] border border-cream/10 bg-[#04130e] p-2 shadow-[0_22px_60px_-28px_rgba(4,19,14,0.85)] sm:p-3">
              <div className="h-[clamp(300px,54vh,520px)] sm:h-[clamp(380px,56vh,620px)] lg:h-[clamp(380px,calc(100vh_-_230px),880px)]">
                <TacticsCanvas
                  scenario={scenario}
                  currentTime={currentTime}
                  selectedId={selectedId}
                  tool={tool}
                  onSelectActor={handleSelectActor}
                  onMoveActor={handleMoveActor}
                  onMoveWaypoint={handleMoveWaypoint}
                  onAddAt={handleAddAt}
                  focusRequest={focusRequest}
                  onContactReportsChange={setContactReports}
                />
              </div>
            </div>

            <div className="card order-1 p-3">
              <div className="grid grid-cols-5 gap-1.5 sm:flex sm:flex-wrap sm:gap-2" role="toolbar" aria-label="沙盘工具">
                {TOOL_OPTIONS.map((option) => {
                  const Icon = option.icon;
                  const active = tool === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setTool(option.id)}
                      className="inline-flex h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-xl border border-line bg-white px-1 text-[12px] font-semibold text-ink transition-colors hover:border-[var(--theme-primary)] hover:bg-mist sm:h-10 sm:flex-row sm:gap-1.5 sm:px-3 sm:text-[13px]"
                      style={active ? activeToolStyle : undefined}
                      aria-pressed={active}
                    >
                      <Icon size={15} />
                      <span className="sm:hidden">{option.compactLabel}</span>
                      <span className="hidden sm:inline">{option.label}</span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-2.5 text-[12px] leading-snug text-muted sm:text-[12.5px] sm:leading-relaxed">
                {tool === 'select'
                  ? '选择工具下：拖动球员或足球会记录当前时间的位置；拖动带光环的轨迹圆点可直接修改已有路径；空白处拖动可旋转视角。'
                  : tool === 'add-ball'
                    ? '点击球场放置足球；如果场上已有足球，会在当前时间记录它的新位置。'
                    : tool === 'add-goalkeeper'
                      ? '点击球场放置防守守门员（默认优先 1 号）；选中任意球员也可在右侧切换“守门员 / 场上球员”。'
                      : '点击球场放置球员；放置后会自动回到选择工具，可直接拖动球员，再次点击按钮可继续添加。'}
              </p>
            </div>
          </div>

          <aside className="flex min-w-0 flex-col gap-4 md:grid md:grid-cols-2 md:items-start md:gap-4 lg:flex lg:flex-col lg:items-stretch">
            <section className="card order-3 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="eyebrow text-grass">SCENARIO · 场景</p>
                <BackendBadge />
              </div>
              <label className="label mt-3" htmlFor="tactic-title">演示标题</label>
              <input
                id="tactic-title"
                className="input"
                value={scenario.title}
                maxLength={TACTIC_LIMITS.maxTitleLength}
                onChange={(event) => setScenario((previous) => ({ ...previous, title: event.target.value }))}
                placeholder="例如：越位瞬间的跑位"
              />
              <label className="label mt-3" htmlFor="tactic-note">场景说明</label>
              <textarea
                id="tactic-note"
                className="textarea min-h-[70px]"
                rows={2}
                value={scenario.note}
                maxLength={TACTIC_LIMITS.maxNoteLength}
                onChange={(event) => setScenario((previous) => ({ ...previous, note: event.target.value }))}
                placeholder="记录这次战术发生的背景、要讨论的规则问题等（可选）"
              />
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className={secondaryButtonClass} onClick={() => handleModeScenario('sample')}>
                  <RotateCcw size={14} />
                  载入示例
                </button>
                <button type="button" className={secondaryButtonClass} onClick={() => handleModeScenario('empty')}>
                  <ListPlus size={14} />
                  新建空白
                </button>
                <button type="button" className={secondaryButtonClass} onClick={() => handleModeScenario('actions')}>
                  <Swords size={14} />
                  动作与空传演示
                </button>
              </div>
              <p className="mt-2.5 text-[12px] leading-relaxed text-muted">
                {localSavedAt
                  ? `草稿已自动保存在本机 · ${localSavedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
                  : '修改会自动保存在本机浏览器。'}
              </p>
            </section>

            <section className="card order-2 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="eyebrow text-grass">OBJECTS &amp; PATHS · 对象与轨迹</p>
                <span className="chip chip-outline">{scenario.actors.length} 个对象</span>
              </div>

              {selectedActor ? (
                <div className="mt-3 rounded-xl border border-line bg-mist/60 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full"
                      style={{ background: selectedActor.kind === 'player' && selectedActor.isGoalkeeper ? '#6D3DF5' : tacticTeamColor(selectedActor.team) }}
                      aria-hidden="true"
                    />
                    <strong className="text-[14px] font-semibold text-ink">{actorName(selectedActor)}</strong>
                    {selectedActor.kind === 'player' && (
                      <label className="ml-auto inline-flex items-center gap-1.5 text-[12px] text-muted">
                        号码
                        <input
                          type="number"
                          min={1}
                          max={99}
                          className="input !h-8 !w-[62px] !px-2 text-center"
                          value={selectedActor.number}
                          onChange={(event) => handleNumberChange(event.target.value)}
                          aria-label="球员号码"
                        />
                      </label>
                    )}
                  </div>
                  {selectedActor.kind === 'player' && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-white p-2">
                      <span className="px-1 text-[12px] font-medium text-muted">球员角色</span>
                      <div className="flex rounded-lg bg-mist p-0.5" role="group" aria-label="切换球员角色">
                        <button
                          type="button"
                          className={`h-7 rounded-md px-2.5 text-[12px] font-semibold transition-colors ${
                            !selectedActor.isGoalkeeper ? 'bg-[var(--theme-primary)] text-cream' : 'text-muted hover:text-ink'
                          }`}
                          aria-pressed={!selectedActor.isGoalkeeper}
                          onClick={() => handleGoalkeeperToggle(false)}
                        >
                          场上球员
                        </button>
                        <button
                          type="button"
                          className={`h-7 rounded-md px-2.5 text-[12px] font-semibold transition-colors ${
                            selectedActor.isGoalkeeper ? 'bg-[#6D3DF5] text-white' : 'text-muted hover:text-ink'
                          }`}
                          aria-pressed={Boolean(selectedActor.isGoalkeeper)}
                          onClick={() => handleGoalkeeperToggle(true)}
                        >
                          守门员
                        </button>
                      </div>
                      {selectedActor.isGoalkeeper && (
                        <span className="text-[11.5px] text-muted">守门员专属球衣配色、手套与球袜</span>
                      )}
                    </div>
                  )}
                  <p className="mt-2 text-[12px] leading-relaxed text-muted">
                    当前有 {selectedActor.waypoints.length} 个关键帧。点击时间标签可跳到该时刻；拖动球场上带光环的轨迹圆点可直接改路径，也可以停好时间后拖动球员或足球记录新位置。
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {selectedActor.waypoints.map((waypoint, waypointIndex) => (
                      <span
                        key={waypoint.t}
                        className="inline-flex h-7 items-center gap-0.5 rounded-full border border-line bg-white pr-1 text-[11.5px] font-medium text-ink"
                      >
                        <button
                          type="button"
                          className="inline-flex h-7 items-center rounded-full px-2.5 transition-colors hover:bg-mist"
                          onClick={() => {
                            handleJumpToWaypoint(waypoint.t);
                            if (selectedActor.kind === 'ball') {
                              setSelectedBallWaypointIndex(waypointIndex);
                              setSelectedBallSegmentIndex(Math.min(waypointIndex, Math.max(0, selectedActor.waypoints.length - 2)));
                            }
                          }}
                          aria-label={`跳转到 ${formatTacticTime(waypoint.t)} 的关键帧`}
                          title="跳转到该时刻"
                        >
                          {formatTacticTime(waypoint.t)}
                        </button>
                        <button
                          type="button"
                          className="inline-flex h-5 w-5 items-center justify-center rounded-full text-muted transition-colors hover:bg-mist hover:text-ink"
                          onClick={() => handleDeleteWaypoint(waypoint.t)}
                          aria-label={`删除 ${formatTacticTime(waypoint.t)} 的关键帧`}
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className={secondaryButtonClass} onClick={handleAddKeyframe}>
                      <ListPlus size={14} />
                      在当前时间添加轨迹点
                    </button>
                    <button type="button" className={secondaryButtonClass} onClick={handleResetPath}>
                      <History size={14} />
                      清除轨迹
                    </button>
                    <button
                      type="button"
                      className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-[#e4b4ae] bg-white px-2.5 text-[12.5px] font-medium text-[#a52f27] transition-colors hover:bg-[#fceeed]"
                      onClick={handleDeleteSelected}
                    >
                      <Trash2 size={14} />
                      删除对象
                    </button>
                  </div>
                  {pendingConfirm && pendingConfirm.scope === 'actor' && (
                    <InlineDestructiveConfirm
                      meta={pendingConfirm}
                      onConfirm={confirmStagedAction}
                      onCancel={clearDestructiveConfirm}
                    />
                  )}

                  {selectedActor.kind === 'player' && (
                    <div className="mt-3 border-t border-line pt-3" data-testid="action-cue-panel">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[13px] font-semibold text-ink">
                          动作片段 <span className="text-muted">· {relatedPlayerCues.length}</span>
                        </p>
                        <span className="text-[11px] text-muted">只复现表演，不改轨迹与判罚</span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {selectedActor.isGoalkeeper ? (
                          <button type="button" className={secondaryButtonClass} onClick={() => handleAddActionCue('goalkeeper-dive')}>
                            <ListPlus size={13} />
                            添加扑救动作
                          </button>
                        ) : (
                          <>
                            <button type="button" className={secondaryButtonClass} onClick={() => handleAddActionCue('slide-tackle')}>
                              <ListPlus size={13} />
                              添加铲球
                            </button>
                            <button type="button" className={secondaryButtonClass} onClick={() => handleAddActionCue('header-contest')}>
                              <ListPlus size={13} />
                              添加争顶头球
                            </button>
                          </>
                        )}
                      </div>
                      <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">
                        {selectedActor.isGoalkeeper
                          ? '守门员仅可执行扑救（左右 × 上/中/下共六类方向与高度）；铲球与争顶只用于非守门员场上球员。'
                          : '默认添加在开始时刻=当前时间附近；左右方向相对球员面朝方向。同一球员同一时刻只能执行一个动作，冲突会被阻止并提示。'}
                      </p>

                      {relatedPlayerCues.length === 0 ? (
                        <p className="mt-2 rounded-lg border border-dashed border-line px-2.5 py-2.5 text-[12px] text-muted">
                          暂无动作片段。把左侧时间轴拖到想要的开始时刻，再点击上方添加按钮。
                        </p>
                      ) : (
                        <div className="mt-2.5 space-y-2.5">
                          {relatedPlayerCues.map((cue) => {
                            const mainActor = scenario.actors.find((a) => a.id === cue.actorId) ?? selectedActor;
                            const partnerActor = cue.partnerId ? scenario.actors.find((a) => a.id === cue.partnerId) : undefined;
                            const opponentCandidates = scenario.actors.filter(
                              (a) =>
                                a.kind === 'player' &&
                                !a.isGoalkeeper &&
                                a.id !== mainActor.id &&
                                a.team !== mainActor.team,
                            );
                            const span = Number((cue.endTime - cue.startTime).toFixed(2));
                            const isTouchId = cue.headerTouchId || cue.actorId;
                            const toucherName = (scenario.actors.find((a) => a.id === isTouchId) && actorName(scenario.actors.find((a) => a.id === isTouchId)!)) || '主执行球员';
                            const contactReport = contactReportMap.get(cue.id);
                            return (
                              <div key={cue.id} className="rounded-xl border border-line bg-white p-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-1.5">
                                  <strong className="text-[12.5px] font-semibold text-ink">{actionCueKindLabel(cue)}</strong>
                                  <span className="text-[11px] text-muted">
                                    {cue.actorId !== selectedActor.id ? '本球员为争顶第二参与者' : `结束 ${cue.endTime.toFixed(2)}s`}
                                  </span>
                                </div>
                                {contactReport && (
                                  contactReport.ok ? (
                                    <div
                                      className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md bg-emerald-50 px-2 py-1 text-[11px] text-emerald-900"
                                      data-testid={`cue-contact-status-${cue.id}`}
                                      data-contact-ok="true"
                                    >
                                      <span>接触对位正常 · 球面间隙 {contactReport.surfaceGapM.toFixed(2)}m</span>
                                      <span className="text-emerald-800/80">（{contactPointSemanticLabel(cue)} · 球底 {contactReport.ballBottomHeightM.toFixed(2)}m）</span>
                                    </div>
                                  ) : (
                                    <div
                                      className="mt-1.5 rounded-md border border-[#efc4b8] bg-[#fff3ee] px-2 py-1.5 text-[11.5px] leading-snug text-[#9a2d22]"
                                      data-testid={`cue-contact-status-${cue.id}`}
                                      data-contact-ok="false"
                                    >
                                      <strong>接触严重错位提示（对位阈值：球面间隙 &gt;0.40m 或方向异常）</strong>
                                      <ul className="mt-0.5 list-disc pl-4">
                                        {contactReport.warnings.map((w) => <li key={w}>{w}</li>)}
                                      </ul>
                                      <span className="mt-0.5 block text-[10.5px] text-[#9a2d22]/80">
                                        调整接触时刻附近的足球关键帧位置、飞行段弧顶高度或动作接触时刻后，本提示会自动重新测量。
                                      </span>
                                    </div>
                                  )
                                )}

                                <div className="mt-2 grid grid-cols-3 gap-1.5">
                                  <ActionNumberField
                                    value={cue.startTime}
                                    min={0}
                                    max={scenario.duration}
                                    label="开始 (s)"
                                    ariaLabel={`动作开始时间 ${cue.id}`}
                                    onCommit={(v) => handleEditCueTiming(cue, 'start', v)}
                                  />
                                  <ActionNumberField
                                    value={span}
                                    min={TACTIC_LIMITS.minActionDuration}
                                    max={TACTIC_LIMITS.maxActionDuration}
                                    label="持续 (s)"
                                    ariaLabel={`动作持续时间 ${cue.id}`}
                                    onCommit={(v) => handleEditCueTiming(cue, 'duration', v)}
                                  />
                                  <ActionNumberField
                                    value={cue.contactTime}
                                    min={cue.startTime}
                                    max={cue.endTime}
                                    label="接触 (s)"
                                    ariaLabel={`动作接触时刻 ${cue.id}`}
                                    onCommit={(v) => handleEditCueTiming(cue, 'contact', v)}
                                  />
                                </div>

                                {cue.kind === 'slide-tackle' && (
                                  <div className="mt-2 flex items-center gap-2 text-[12px] text-muted">
                                    <span>铲球脚</span>
                                    <select
                                      className="select !h-8 flex-1 text-[12.5px]"
                                      aria-label={`铲球脚变体 ${cue.id}`}
                                      value={cue.foot ?? 'right'}
                                      onChange={(e) =>
                                        handleEditCueVariant(cue, { foot: e.target.value as TacticSlideFoot }, `已切换为${e.target.value === 'left' ? '左脚' : '右脚'}铲球。`)
                                      }
                                    >
                                      <option value="right">右脚铲球</option>
                                      <option value="left">左脚铲球</option>
                                    </select>
                                  </div>
                                )}

                                {cue.kind === 'goalkeeper-dive' && (
                                  <div className="mt-2">
                                    <p className="mb-1 text-[11.5px] text-muted">扑救方向与高度（相对门将面朝方向）</p>
                                    <div className="grid grid-cols-3 gap-1" role="group" aria-label={`扑救六向选择 ${cue.id}`}>
                                      {DIVE_BUTTONS.map((opt) => {
                                        const active = (cue.side ?? 'left') === opt.side && (cue.heightLevel ?? 'mid') === opt.heightLevel;
                                        return (
                                          <button
                                            key={opt.label}
                                            type="button"
                                            aria-pressed={active}
                                            aria-label={`扑救方向 ${opt.label} ${cue.id}`}
                                            onClick={() =>
                                              handleEditCueVariant(cue, { side: opt.side, heightLevel: opt.heightLevel }, `扑救已设为「${opt.label}」。`)
                                            }
                                            className={`h-8 rounded-md text-[12px] font-semibold transition-colors ${
                                              active
                                                ? 'bg-[#6D3DF5] text-white'
                                                : 'border border-line bg-mist/50 text-ink hover:bg-mist'
                                            }`}
                                          >
                                            {opt.label}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}

                                {cue.kind === 'header-contest' && (
                                  <div className="mt-2 space-y-1.5 text-[12px] text-muted">
                                    <label className="flex items-center justify-between gap-2">
                                      <span className="shrink-0">争顶搭档</span>
                                      <select
                                        className="select !h-8 min-w-0 flex-1 text-[12px]"
                                        aria-label={`双人争顶搭档 ${cue.id}`}
                                        value={cue.partnerId ?? ''}
                                        onChange={(e) =>
                                          handleEditCueVariant(
                                            cue,
                                            e.target.value
                                              ? { partnerId: e.target.value, headerTouchId: cue.headerTouchId || cue.actorId }
                                              : { partnerId: undefined, headerTouchId: mainActor.id },
                                            e.target.value ? '已加入第二名对方场上球员共同争顶。' : '已改为单人争顶头球。',
                                          )
                                        }
                                      >
                                        <option value="">单人争顶（不加搭档）</option>
                                        {opponentCandidates.map((opp) => (
                                          <option key={opp.id} value={opp.id}>{actorName(opp)}</option>
                                        ))}
                                      </select>
                                    </label>
                                    <label className="flex items-center justify-between gap-2">
                                      <span className="shrink-0">头球触球者</span>
                                      <select
                                        className="select !h-8 min-w-0 flex-1 text-[12px]"
                                        aria-label={`头球触球者选择 ${cue.id}`}
                                        value={isTouchId}
                                        onChange={(e) => handleEditCueVariant(cue, { headerTouchId: e.target.value }, `已指定「${actorName(scenario.actors.find((a) => a.id === e.target.value) ?? mainActor)}」为头球触球者。`)}
                                      >
                                        <option value={mainActor.id}>{actorName(mainActor)}</option>
                                        {partnerActor && <option value={partnerActor.id}>{actorName(partnerActor)}（搭档）</option>}
                                      </select>
                                    </label>
                                    <p className="text-[11px] leading-snug text-muted">
                                      当前触球者：{toucherName}。足球飞行弧顶与接触时刻是否重合由你自行用球路关键帧安排，系统不锁死球路。
                                    </p>
                                  </div>
                                )}

                                <div className="mt-2 flex flex-wrap gap-1.5">
                                  <button type="button" className={secondaryButtonClass + ' !h-8 !text-[12px]'} onClick={() => { handleJumpToWaypoint(cue.startTime); focusCueRegion(cue, cue.startTime); }}>
                                    跳至开始
                                  </button>
                                  <button type="button" className={secondaryButtonClass + ' !h-8 !text-[12px]'} title="跳到接触时刻并把镜头对准动作区域" onClick={() => { handleJumpToWaypoint(cue.contactTime); focusCueRegion(cue, cue.contactTime); }}>
                                    跳至接触
                                  </button>
                                  <button
                                    type="button"
                                    className="ml-auto inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[12px] font-medium text-[#a52f27] transition-colors hover:bg-[#fceeed]"
                                    aria-label={`删除动作 ${cue.id}`}
                                    onClick={() => handleDeleteCue(cue)}
                                  >
                                    <Trash2 size={13} />
                                    删除
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {selectedActor.kind === 'ball' && activeSegFrom && activeSegTo && activeHeightWp && (
                    <div className="mt-3 border-t border-line pt-3" data-testid="ball-flight-panel">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[13px] font-semibold text-ink">球路段与离地高度</p>
                        <span className="text-[11px] text-muted">高度为球底离草皮米数</span>
                      </div>
                      <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">
                        高度单位均为物理米（与球门 2.44m / 2.0m 同尺度）。地面滚动段必须两端离地 0m 全程贴地；端点抬高会自动转为飞行过渡段，切回地面需先将两端高度归零。
                      </p>
                      {ballSegmentCount > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {Array.from({ length: ballSegmentCount }, (_, i) => {
                            const from = ballWaypoints[i];
                            const to = ballWaypoints[i + 1];
                            const active = i === activeSegIndex;
                            return (
                              <button
                                key={`${from.t}-${to.t}`}
                                type="button"
                                aria-pressed={active}
                                aria-label={`选择第 ${i + 1} 个球路段`}
                                onClick={() => {
                                  setSelectedBallSegmentIndex(i);
                                  handleJumpToWaypoint(Number(((from.t + to.t) / 2).toFixed(2)));
                                }}
                                className={`h-7 rounded-md px-2 text-[11.5px] font-medium transition-colors ${
                                  active ? 'bg-[var(--theme-primary)] text-cream' : 'border border-line bg-white text-ink hover:bg-mist'
                                }`}
                              >
                                段 {i + 1} {from.t.toFixed(1)}–{to.t.toFixed(1)}s{from.flight ? ' · 飞' : ''}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <div className="mt-2 rounded-xl border border-line bg-white p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[12px] text-ink">
                          <strong>第 {activeSegIndex + 1} 段：{formatTacticTime(activeSegFrom.t)} → {formatTacticTime(activeSegTo.t)}</strong>
                          <span className="text-[11px] text-muted">两端高度 {waypointHeight(activeSegFrom).toFixed(1)} / {waypointHeight(activeSegTo).toFixed(1)}m</span>
                        </div>
                        <div className="mt-2 flex rounded-lg bg-mist p-0.5" role="group" aria-label={`球路段滚动或飞行 ${activeSegIndex + 1}`}>
                          <button
                            type="button"
                            aria-pressed={!activeSegFrom.flight}
                            onClick={() => handleBallSegmentFlight(activeSegIndex, false)}
                            className={`h-8 flex-1 rounded-md text-[12.5px] font-semibold transition-colors ${
                              !activeSegFrom.flight ? 'bg-[var(--theme-primary)] text-cream' : 'text-muted hover:text-ink'
                            }`}
                          >
                            地面滚动段
                          </button>
                          <button
                            type="button"
                            aria-pressed={activeSegFrom.flight === true}
                            onClick={() => handleBallSegmentFlight(activeSegIndex, true)}
                            className={`h-8 flex-1 rounded-md text-[12.5px] font-semibold transition-colors ${
                              activeSegFrom.flight ? 'bg-[var(--theme-primary)] text-cream' : 'text-muted hover:text-ink'
                            }`}
                          >
                            空中飞行段
                          </button>
                        </div>
                        {activeSegFrom.flight && (
                          <div className="mt-2">
                            <ActionNumberField
                              value={activeSegFrom.arcHeight ?? defaultFlightArcHeight(scenario.mode, activeSegFrom, activeSegTo)}
                              min={0.2}
                              max={TACTIC_LIMITS.maxBallHeight}
                              step={0.2}
                              label={`第 ${activeSegIndex + 1} 段弧顶高度（m）`}
                              ariaLabel={`第 ${activeSegIndex + 1} 段弧顶高度`}
                              onCommit={(v) => handleBallSegmentArcHeight(activeSegIndex, v)}
                            />
                          </div>
                        )}
                      </div>

                      <div className="mt-2 flex flex-wrap items-end gap-2 rounded-xl border border-line bg-white p-2.5">
                        <label className="min-w-0 flex-1 text-[11px] text-muted">
                          <span className="mb-1 block">选择足球关键帧</span>
                          <select
                            className="select !h-8 w-full text-[12px]"
                            aria-label="选择足球关键帧设置离地高度"
                            value={activeWpIndex}
                            onChange={(e) => setSelectedBallWaypointIndex(Number(e.target.value))}
                          >
                            {ballWaypoints.map((wp, i) => (
                              <option key={wp.t} value={i}>
                                {formatTacticTime(wp.t)} 处关键帧
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="w-[118px] shrink-0">
                          <ActionNumberField
                            value={waypointHeight(activeHeightWp)}
                            min={0}
                            max={TACTIC_LIMITS.maxBallHeight}
                            step={0.2}
                            label="关键帧离地高度 (m)"
                            ariaLabel="足球关键帧离地高度"
                            onCommit={(v) => handleBallWaypointHeight(activeHeightWp.t, v)}
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <p className="mt-3 text-[13px] leading-relaxed text-muted">
                  在球场上点击一个对象，或者从下面的对象列表中选择，即可编辑它的号码、位置和轨迹。
                </p>
              )}

              <div className="mt-4 border-t border-line pt-3">
                <p className="label !mb-2">场上对象</p>
                {scenario.actors.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-line px-3 py-4 text-center text-[12.5px] text-muted">
                    场上还没有对象。使用上方「添加进攻球员」「添加防守球员」「添加守门员」「添加 / 移动足球」开始摆位。
                  </p>
                ) : (
                  <div className="max-h-[190px] space-y-1.5 overflow-y-auto pr-1 2xl:max-h-[300px]">
                    {scenario.actors.map((actor) => {
                      const active = actor.id === selectedId;
                      return (
                        <button
                          key={actor.id}
                          type="button"
                          onClick={() => handleSelectActor(actor.id)}
                          className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-[12.5px] transition-colors ${
                            active
                              ? 'border-[var(--theme-primary)] bg-[var(--theme-accent-soft)] font-semibold text-ink'
                              : 'border-transparent bg-mist/50 text-ink hover:border-line hover:bg-mist'
                          }`}
                          aria-pressed={active}
                        >
                          <span
                            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ background: tacticTeamColor(actor.team) }}
                            aria-hidden="true"
                          />
                          <span className="truncate">{actorName(actor)}</span>
                          <span className="ml-auto shrink-0 text-[11px] font-normal text-muted">
                            {actor.waypoints.length} 个位置
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>

            <section className="card order-1 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="eyebrow text-grass">TIMELINE · 时间轴</p>
                <span className="font-display text-[15px] font-semibold tabular-nums text-ink">
                  {formatTacticTime(currentTime)} / {formatTacticTime(scenario.duration)}
                </span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button type="button" className={playbackButtonClass} onClick={togglePlay}>
                  {playing ? <Pause size={15} /> : <Play size={15} />}
                  {playing ? '暂停' : '播放'}
                </button>
                <button
                  type="button"
                  className={`${secondaryButtonClass} !h-10 shrink-0 px-2 sm:px-2.5`}
                  onClick={() => {
                    setPlaying(false);
                    setCurrentTime(0);
                  }}
                >
                  <SkipBack size={14} />
                  回到开头
                </button>
                <label className="ml-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12px] text-muted">
                  速度
                  <select
                    className="select !h-9 !w-[68px] !px-2 !pr-7 text-[12.5px] sm:!w-[72px]"
                    value={speed}
                    onChange={(event) => setSpeed(Number(event.target.value))}
                    aria-label="播放速度"
                  >
                    {SPEEDS.map((value) => (
                      <option key={value} value={value}>{value}x</option>
                    ))}
                  </select>
                </label>
              </div>
              <input
                type="range"
                className="mt-4 w-full cursor-pointer accent-[var(--theme-accent)]"
                min={0}
                max={scenario.duration}
                step={0.05}
                value={Math.min(scenario.duration, currentTime)}
                onChange={(event) => handleScrub(Number(event.target.value))}
                aria-label="演示时间轴"
              />
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                <span>0.0s</span>
                <label className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={loop}
                    onChange={(event) => setLoop(event.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--theme-primary)]"
                  />
                  循环播放
                </label>
                <span>{scenario.duration.toFixed(1)}s</span>
              </div>
              <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between sm:gap-3">
                <div className="flex w-[136px] shrink-0 items-end gap-1.5">
                  <ActionNumberField
                    id="tactic-duration"
                    value={scenario.duration}
                    min={TACTIC_LIMITS.minDuration}
                    max={TACTIC_LIMITS.maxDuration}
                    step={0.5}
                    label="演示时长 (秒)"
                    ariaLabel="演示时长 秒"
                    onCommit={handleDurationChange}
                  />
                  <span className="pb-1.5 text-[12px] text-muted">秒</span>
                </div>
                <span className="text-[11.5px] leading-snug text-muted">输入后按 Enter 或移开焦点生效；缩短时长如影响动作会先请求确认</span>
              </div>
              {pendingConfirm && pendingConfirm.scope === 'duration' && (
                <InlineDestructiveConfirm
                  meta={pendingConfirm}
                  onConfirm={confirmStagedAction}
                  onCancel={clearDestructiveConfirm}
                />
              )}

              <div className="mt-3 border-t border-line pt-2.5" data-testid="action-timeline-markers">
                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11.5px] text-muted">
                  <span>动作时间标记 · {(scenario.actionCues ?? []).length} 个（点击标记跳到接触时刻并选中该球员）</span>
                  <span className="text-[11px]">竖亮线为接触时刻</span>
                </div>
                <div
                  ref={markerTrackRef}
                  className="relative mt-2 w-full overflow-hidden rounded-lg border border-line bg-mist"
                  style={{ height: markerLayout.trackHeightPx }}
                  data-testid="action-marker-lanes"
                  data-lane-count={markerLayout.laneCount}
                >
                  {markerLayout.items.map((item) => {
                    const { cue } = item;
                    const tickPct = ((cue.contactTime - cue.startTime) / Math.max(1e-4, cue.endTime - cue.startTime)) * 100;
                    const bg =
                      cue.kind === 'slide-tackle'
                        ? 'rgba(242,194,48,0.42) border-[#c49a15]'
                        : cue.kind === 'header-contest'
                          ? 'rgba(47,184,166,0.34) border-court-teal'
                          : 'rgba(109,61,245,0.30) border-[#6D3DF5]';
                    return (
                      <button
                        key={cue.id}
                        type="button"
                        data-lane={item.lane}
                        data-cue-id={cue.id}
                        className={`absolute overflow-hidden rounded-md border text-[11px] font-semibold text-ink shadow-sm transition-transform hover:brightness-105 ${bg}`}
                        style={{ left: item.leftPx, width: item.widthPx, top: item.topPx, height: item.heightPx }}
                        title={`${actionCueKindLabel(cue)}（第 ${item.lane + 1} 轨）：${cue.startTime.toFixed(2)}s 开始，${cue.contactTime.toFixed(2)}s 接触，${cue.endTime.toFixed(2)}s 结束；点击跳到接触时刻并聚焦镜头`}
                        aria-label={`时间轴动作标记 ${actionCueKindLabel(cue)} 接触时刻 ${cue.contactTime}s`}
                        onClick={() => {
                          setSelectedId(cue.actorId);
                          setTool('select');
                          handleJumpToWaypoint(cue.contactTime);
                          focusCueRegion(cue, cue.contactTime);
                        }}
                      >
                        <span
                          className="pointer-events-none absolute inset-y-0 z-0 w-[2px] bg-[#b3342b]"
                          style={{ left: `${Math.min(96, Math.max(2, tickPct))}%` }}
                          aria-hidden="true"
                        />
                        <span className="pointer-events-none relative z-10 block truncate px-1.5 text-left" style={{ lineHeight: `${item.heightPx}px` }}>
                          {actionMarkerShortLabel(cue)} · {cue.contactTime.toFixed(1)}s
                        </span>
                      </button>
                    );
                  })}
                  {(scenario.actionCues ?? []).length === 0 && (
                    <span className="flex h-full items-center px-2 text-[11px] text-muted/80">当前场景暂无动作片段</span>
                  )}
                </div>
              </div>
            </section>

            <section className="card order-4 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="eyebrow text-grass">CLOUD &amp; FILE · 保存与导入</p>
                {user && <span className="chip chip-forest">{user.displayName}</span>}
              </div>
              {authLoading ? (
                <p className="mt-3 text-[12.5px] text-muted">正在读取登录状态…</p>
              ) : user ? (
                <div className="mt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void handleSaveCloud()}
                      disabled={cloudBusy}
                    >
                      <CloudUpload size={14} />
                      {cloudBusy ? '保存中…' : currentSavedId ? '更新云端保存' : '保存到云端'}
                    </button>
                    {currentSavedId && <span className="text-[12px] text-muted">已关联云端演示</span>}
                  </div>
                </div>
              ) : (
                <div className="mt-3">
                  <p className="notice notice-info">
                    <span>
                      当前未登录，修改会自动保存在本机浏览器；登录后可以把演示保存到云端，并在不同设备载入。
                    </span>
                  </p>
                  <a href="/login?no_intro=1&next=%2Ftactics%3Fno_intro%3D1" className="btn btn-primary btn-sm mt-2.5">
                    <LogIn size={14} />
                    登录后保存
                  </a>
                </div>
              )}

              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className={secondaryButtonClass} onClick={handleExport}>
                  <Download size={14} />
                  导出 JSON
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={14} />
                  导入 JSON
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(event) => void handleImportFile(event.target.files?.[0])}
                />
              </div>

              {user && (
                <div className="mt-4 border-t border-line pt-3">
                  <div className="flex items-center justify-between">
                    <p className="label !mb-0">我的云端演示</p>
                    {cloudListBusy && <span className="text-[11.5px] text-muted">同步中…</span>}
                  </div>
                  {cloudList.length === 0 ? (
                    <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
                      还没有云端演示。完成摆位后点击「保存到云端」。
                    </p>
                  ) : (
                    <div className="mt-2 max-h-[190px] space-y-1.5 overflow-y-auto pr-1 2xl:max-h-[300px]">
                      {cloudList.map((item) => (
                        <div
                          key={item.id}
                          className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 ${
                            currentSavedId === item.id
                              ? 'border-[var(--theme-primary)] bg-[var(--theme-accent-soft)]'
                              : 'border-line bg-white'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleLoadCloud(item)}
                            className="min-w-0 flex-1 truncate text-left text-[12.5px] font-medium text-ink hover:text-grass"
                            title={`载入「${item.title}」`}
                          >
                            {item.title}
                          </button>
                          <span className="shrink-0 text-[11px] text-muted">
                            {item.mode === 'futsal' ? '五人制' : '十一人制'}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleDeleteCloud(item.id)}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-[#fceeed] hover:text-[#a52f27]"
                            aria-label={`删除云端演示「${item.title}」`}
                            disabled={cloudBusy}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          </aside>
        </div>

        <section className="mt-5 grid gap-3 sm:grid-cols-3">
          <div className="card-flat p-4">
            <p className="eyebrow text-grass">01 · 摆位</p>
            <p className="mt-2 text-[13px] leading-relaxed text-muted">
              点击工具后在球场上放置进攻球员、防守球员、守门员和足球。号码标签保留队伍色，守门员另有专属球衣配色与门将手套外观。
            </p>
          </div>
          <div className="card-flat p-4">
            <p className="eyebrow text-grass">02 · 记录轨迹</p>
            <p className="mt-2 text-[13px] leading-relaxed text-muted">
              把时间轴停在某个时刻并拖动球员或足球可记录新位置；选中对象后，也可直接拖动球场上的轨迹圆点调整已有路径。
            </p>
          </div>
          <div className="card-flat p-4">
            <p className="eyebrow text-grass">03 · 回放与保存</p>
            <p className="mt-2 text-[13px] leading-relaxed text-muted">
              调整速度、循环播放或拖动时间轴复现场景。未登录也可本机自动保存与导出 JSON；登录后可云端保存。
            </p>
          </div>
        </section>
      </section>
    </>
  );
}

export default function TacticsApp() {
  return (
    <AuthProvider>
      <TacticsWorkspace />
    </AuthProvider>
  );
}


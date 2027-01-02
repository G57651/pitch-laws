import { useEffect, useMemo, useRef, useCallback, useState } from 'react';
import {
  CircleDot,
  CloudUpload,
  Download,
  Hand,
  History,
  ListPlus,
  MousePointer2,
  Pause,
  Play,
  RotateCcw,
  Shield,
  SkipBack,
  Swords,
  Trash2,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './AuthProvider';
import TacticsCanvas, { type TacticsFocusRequest, type TacticsOfflineReplayController, type TacticsTool } from './TacticsCanvas';
import AccountGateDialog from './AccountGateDialog';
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
  editActionCueTimeByDrag,
  placeBallAt,
  previewDurationChangeCues,
  previewRemoveActorCues,
  removeActionCue,
  removeActor,
  removeWaypoint,
  resolveDiveDirection,
  rescaleScenario,
  resetActorPath,
  setActorFacing,
  setActionCueDiveTarget,
  setActorGoalkeeper,
  setBallSegmentFlight,
  setBallWaypointHeight,
  setScenarioDuration,
  summarizeAffectedCues,
  tacticTeamColor,
  facingRelativeLabel,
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
import {
  defaultReplayVideoDimensions,
  downloadReplayBlob,
  exportReplayMp4,
  isAccountProtectedActionAllowed,
  type AccountProtectedAction,
  ReplayExportCancelledError,
} from '@/lib/replay-export';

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

function toucherNameOf(cue: TacticActionCue, scenario: TacticScenario): string {
  const a = scenario.actors.find((item) => item.id === (cue.headerTouchId || cue.actorId));
  return a ? actorName(a) : '主球员';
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
  const [scenario, setScenarioRaw] = useState<TacticScenario>(() => createSampleScenario('11'));
  const scenarioRef = useRef(scenario);
  const [undoStack, setUndoStack] = useState<TacticScenario[]>([]);
  const lastCoalesceRef = useRef<{ key: string; at: number } | null>(null);
  useEffect(() => {
    scenarioRef.current = scenario;
  }, [scenario]);
  const setScenario = (
    action: TacticScenario | ((prev: TacticScenario) => TacticScenario),
    options?: { recordHistory?: boolean; coalesceKey?: string },
  ) => {
    const prev = scenarioRef.current;
    const next = typeof action === 'function' ? action(prev) : action;
    if (Object.is(next, prev)) return;
    scenarioRef.current = next;
    if (options?.recordHistory === false) {
      lastCoalesceRef.current = null;
    } else {
      const now = Date.now();
      const key = options?.coalesceKey;
      const coalesce = Boolean(key && lastCoalesceRef.current?.key === key && now - lastCoalesceRef.current.at < 1000);
      if (coalesce) {
        // 合并连续拖拽帧时保持栈顶“本次手势开始前的原始快照”不变，只刷新时间戳
        lastCoalesceRef.current = { key: key!, at: now };
      } else {
        setUndoStack((stack) => [...stack, prev].slice(-50));
        lastCoalesceRef.current = key ? { key, at: now } : null;
      }
    }
    setScenarioRaw(next);
  };
  const [hydrated, setHydrated] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(true);
  const [tool, setTool] = useState<TacticsTool>('select');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedCueId, setSelectedCueId] = useState<string | null>(null);
  const [expandedCueId, setExpandedCueId] = useState<string | null>(null);
  const [cueInlineNotice, setCueInlineNotice] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [arcInlineNote, setArcInlineNote] = useState<string | null>(null);
  const [diveTargetNotice, setDiveTargetNotice] = useState<{ cueId: string; text: string } | null>(null);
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
  const offlineReplayRef = useRef<TacticsOfflineReplayController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [authGateAction, setAuthGateAction] = useState<AccountProtectedAction | null>(null);
  const authGateReturnFocusRef = useRef<HTMLElement | null>(null);
  const saveCloudBtnRef = useRef<HTMLButtonElement | null>(null);
  const exportVideoBtnRef = useRef<HTMLButtonElement | null>(null);
  const exportProgressFillRef = useRef<HTMLDivElement | null>(null);
  const exportProgressBtnLabelRef = useRef<HTMLSpanElement | null>(null);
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
    setScenario(initial, { recordHistory: false });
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

  const handleSelectActorFromList = (actor: TacticActor) => {
    handleSelectActor(actor.id);
    const pt = actorPointAt(actor, currentTime);
    if (pt) triggerFocusRegion([{ x: pt.x, y: pt.y }], actor.kind === 'ball' ? 4.2 : 4.6);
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

  const commitCue = (cue: TacticActionCue, replaceId: string, coalesceKey?: string): TacticActionCue | null => {
    const result = upsertActionCue(scenarioRef.current, cue, replaceId);
    if (result.error || !result.scenario.actionCues) {
      setCueInlineNotice({ kind: 'error', text: result.error ?? '动作参数与其他动作冲突，未修改。' });
      return null;
    }
    setCueInlineNotice(null);
    setScenario(result.scenario, coalesceKey ? { coalesceKey } : undefined);
    return result.scenario.actionCues.find((c) => c.id === replaceId || c.id === cue.id) ?? result.scenario.actionCues[result.scenario.actionCues.length - 1] ?? null;
  };

  const handleAddActionCue = (kind: TacticActionKind) => {
    if (!selectedActor || selectedActor.kind !== 'player') return;
    const defaultSpan = kind === 'slide-tackle' ? 2.4 : kind === 'header-contest' ? 2.2 : 2.3;
    const duration = Math.min(defaultSpan, scenario.duration - 0.4);
    if (duration < TACTIC_LIMITS.minActionDuration) {
      setCueInlineNotice({ kind: 'error', text: '当前演示时长不足以容纳新动作，请先在时间轴下方增加演示时长。' });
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
    const result = upsertActionCue(scenarioRef.current, cue);
    if (result.error) {
      setCueInlineNotice({ kind: 'error', text: `${result.error}。请先在时间轴上拖动已有动作错开时间，或撤销上一次添加。` });
      return;
    }
    setCueInlineNotice(null);
    setPlaying(false);
    setTool('select');
    setScenario(result.scenario);
    const added = (result.scenario.actionCues ?? []).find(
      (c) => c.actorId === cue.actorId && c.kind === cue.kind && Math.abs(c.startTime - cue.startTime) < 0.05,
    );
    setSelectedCueId(added?.id ?? null);
    const actorPt = actorPointAt(selectedActor, currentTime);
    if (actorPt) triggerFocusRegion([{ x: actorPt.x, y: actorPt.y }], kind === 'goalkeeper-dive' ? 5.4 : 4.4);
    // 新动作默认只显示为简洁摘要芯片（不展开大编辑卡），球场上立即可拖方向手柄、时间轴可拖时间滑块
    setExpandedCueId(null);
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((stack) => stack.slice(0, -1));
    lastCoalesceRef.current = null;
    scenarioRef.current = previous;
    setScenarioRaw(previous);
    setCueInlineNotice(null);
    setArcInlineNote(null);
    if (!previous.actors.some((a) => a.id === selectedId)) {
      setSelectedId(previous.actors[0]?.id ?? null);
    }
    if (selectedCueId && !(previous.actionCues ?? []).some((c) => c.id === selectedCueId)) {
      setSelectedCueId(null);
      setExpandedCueId(null);
    } else if (expandedCueId && !(previous.actionCues ?? []).some((c) => c.id === expandedCueId)) {
      setExpandedCueId(null);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.key.toLowerCase() !== 'z') return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      event.preventDefault();
      handleUndo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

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
      const ratio = span > 0 ? (cue.contactTime - cue.startTime) / span : 0.45;
      contactTime = startTime + nextValue * Math.min(0.88, Math.max(0.12, ratio));
      contactTime = Number(contactTime.toFixed(2));
      endTime = Number(endTime.toFixed(2));
    } else {
      const minC = cue.startTime + 0.08;
      const maxC = cue.endTime - 0.08;
      contactTime = Number(Math.min(maxC, Math.max(minC, nextValue)).toFixed(2));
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
      setCueInlineNotice({
        kind: 'info',
        text: `已自动收拢为 ${canonical.toFixed(2)}s（需满足 ${TACTIC_LIMITS.minActionDuration}–${TACTIC_LIMITS.maxActionDuration}s 时长且不与其他动作重叠）。`,
      });
    }
    return canonical;
  };

  const handleCueTimelineRange = (cue: TacticActionCue, part: 'start' | 'contact' | 'end', value: number) => {
    const res = editActionCueTimeByDrag(scenarioRef.current, cue.id, part, value);
    if (res.error) {
      setCueInlineNotice({ kind: 'error', text: res.error });
      return;
    }
    setCueInlineNotice(null);
    setPlaying(false);
    setScenario(res.scenario, { coalesceKey: `timeline-range-${part}-${cue.id}` });
  };

  const handleEditCueVariant = (cue: TacticActionCue, patch: Partial<TacticActionCue>, _labelText?: string): boolean => {
    const next: TacticActionCue = { ...cue, ...patch };
    if (patch.partnerId === undefined && 'partnerId' in patch) delete next.partnerId;
    if (!next.partnerId && next.kind === 'header-contest') next.headerTouchId = next.actorId;
    return commitCue(next, cue.id) !== null;
  };

  const handleDeleteCue = (cue: TacticActionCue) => {
    setScenario((previous) => removeActionCue(previous, cue.id));
    setCueInlineNotice(null);
    if (expandedCueId === cue.id) setExpandedCueId(null);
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

  const handleFlightArcHeightLive = (segmentIndex: number, arcHeight: number) => {
    if (!selectedActor || selectedActor.kind !== 'ball') return;
    const ballId = selectedActor.id;
    setPlaying(false);
    const next = setBallSegmentFlight(scenarioRef.current, ballId, segmentIndex, true, arcHeight);
    setScenario(next, { coalesceKey: `arc-height-${ballId}-${segmentIndex}` });
    const ballAfter = next.actors.find((a) => a.id === ballId && a.kind === 'ball');
    const sortedWps = ballAfter ? [...ballAfter.waypoints].sort((a, b) => a.t - b.t) : [];
    const savedArc = sortedWps[segmentIndex]?.arcHeight ?? arcHeight;
    if (Math.abs(savedArc - arcHeight) > 0.004) {
      const from = sortedWps[segmentIndex];
      const to = sortedWps[segmentIndex + 1];
      setArcInlineNote(`弧顶已规范为 ${savedArc.toFixed(2)} m（不低于较高一端离地高度 ${Math.max(from ? waypointHeight(from) : 0, to ? waypointHeight(to) : 0).toFixed(2)} m 加 0.2 m）。`);
    } else {
      setArcInlineNote(null);
    }
  };

  const handleBallSegmentArcHeight = (segmentIndex: number, arcHeight: number): number => {
    if (!selectedActor || selectedActor.kind !== 'ball') return arcHeight;
    const ballId = selectedActor.id;
    const next = setBallSegmentFlight(scenarioRef.current, ballId, segmentIndex, true, arcHeight);
    setScenario(next);
    const ballAfter = next.actors.find((a) => a.id === ballId && a.kind === 'ball');
    const sortedWps = ballAfter ? [...ballAfter.waypoints].sort((a, b) => a.t - b.t) : [];
    const savedArc = sortedWps[segmentIndex]?.arcHeight ?? arcHeight;
    if (Math.abs(savedArc - arcHeight) > 0.004) {
      const from = sortedWps[segmentIndex];
      const to = sortedWps[segmentIndex + 1];
      setArcInlineNote(`弧顶已规范为 ${savedArc.toFixed(2)} m（不低于较高一端离地高度 ${Math.max(from ? waypointHeight(from) : 0, to ? waypointHeight(to) : 0).toFixed(2)} m 加 0.2 m）。`);
    } else {
      setArcInlineNote(null);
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

  const handleSetActorFacingLive = (actorId: string, facingRad: number) => {
    setPlaying(false);
    setScenario((previous) => setActorFacing(previous, actorId, facingRad), { coalesceKey: `facing-${actorId}` });
  };

  const handleResetActorFacing = (actorId: string) => {
    setScenario((previous) => setActorFacing(previous, actorId, null));
  };

  const handleSetDiveTargetLive = (cueId: string, target: { dx: number; dz: number }) => {
    const res = setActionCueDiveTarget(scenarioRef.current, cueId, target);
    if (res.error) {
      setCueInlineNotice({ kind: 'error', text: res.error });
      return;
    }
    setCueInlineNotice(null);
    setPlaying(false);
    setScenario(res.scenario, { coalesceKey: `dive-${cueId}` });
    setDiveTargetNotice((prev) => {
      if (res.clamped) {
        const text = '目标落在身体背后扇区，已收拢到同侧自然极限方向（不向背后折腰）；可拖动黄色朝向环转身后再拖，或点“朝向对准扑救”。';
        return prev?.cueId === cueId && prev.text === text ? prev : { cueId, text };
      }
      return prev && prev.cueId === cueId ? null : prev;
    });
  };

  const handleAlignFacingToDive = (cue: TacticActionCue) => {
    if (!cue.diveTarget) return;
    const yaw = Math.atan2(cue.diveTarget.dx, cue.diveTarget.dz);
    setScenario((previous) => setActorFacing(previous, cue.actorId, yaw));
    setDiveTargetNotice(null);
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
    setSelectedCueId(null);
    setExpandedCueId(null);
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
    if (!isAccountProtectedActionAllowed(Boolean(user)) || !user) {
      authGateReturnFocusRef.current = saveCloudBtnRef.current;
      setAuthGateAction('cloud-save');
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
      setScenario(saved, { recordHistory: false });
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
    setSelectedCueId(null);
    setExpandedCueId(null);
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

  useEffect(() => {
    return () => {
      exportAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    // 另一标签完成登录后跨标签会话同步更新 user → 门槛解除，收起门槛弹窗（不自动执行任何保存/导出）
    if (user) setAuthGateAction(null);
  }, [user]);

  const closeAuthGate = useCallback(() => {
    setAuthGateAction(null);
  }, []);

  const syncDraftBeforeAuthNavigation = useCallback(() => {
    // 跳转登录/注册前仅同步落盘当前最新场景到本机草稿，不写入任何“登录后自动执行”标记
    try {
      writeScenarioDraftToStorage(window.localStorage, TACTIC_DRAFT_STORAGE_KEY, scenarioRef.current);
    } catch {
      // 本机草稿写入失败不阻断用户前往登录/注册
    }
  }, []);

  const handleExportVideo = async () => {
    if (exportAbortRef.current || exportProgress !== null) return;
    if (!isAccountProtectedActionAllowed(Boolean(user)) || !user) {
      authGateReturnFocusRef.current = exportVideoBtnRef.current;
      setAuthGateAction('mp4-export');
      return;
    }
    const controller = offlineReplayRef.current;
    if (!controller) {
      showNotice('error', '3D 场景尚未就绪，请稍候再点击导出视频。');
      return;
    }

    // 点击导出瞬间读取时长与标题快照；导出固定覆盖 0 → duration 完整一遍，忽略循环勾选与播放头位置
    const duration = scenarioRef.current.duration;
    const title = scenarioRef.current.title;
    const dims = defaultReplayVideoDimensions({
      isCompactViewport: window.innerWidth < 768,
      isMobileUserAgent: /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || ''),
      hardwareConcurrency: navigator.hardwareConcurrency,
    });

    // 记录导出前播放位置与暂停状态（不触碰场景数据与撤销栈）
    const savedTime = currentTime;
    const savedPlaying = playing;
    const abortController = new AbortController();
    exportAbortRef.current = abortController;

    // 暂停实时播放推进，防止与离线逐帧渲染并发改动骨骼
    setPlaying(false);
    setExportProgress(0);

    try {
      const session = controller.startOfflineReplayRender(dims);
      let result: Awaited<ReturnType<typeof exportReplayMp4>>;
      try {
        result = await exportReplayMp4({
          duration,
          title,
          dimensions: dims,
          signal: abortController.signal,
          onProgress: (p) => {
            // 直接更新进度 DOM，不在逐帧过程中触发 React 整树重渲染（仅开始/结束切换面板各一次）
            const pct = Math.min(100, Math.max(0, Math.floor(p * 100)));
            if (exportProgressBtnLabelRef.current) exportProgressBtnLabelRef.current.textContent = `导出中… ${pct}%`;
            if (exportProgressFillRef.current) exportProgressFillRef.current.style.width = `${pct}%`;
          },
          renderFrame: (timeSeconds) => session.renderAtTime(timeSeconds),
        });
      } finally {
        session.dispose();
      }

      // 导出结束后恢复原播放位置与暂停状态
      setCurrentTime(savedTime);
      setPlaying(savedPlaying);

      if (abortController.signal.aborted) {
        showNotice('info', '已取消视频导出，已恢复导出前的播放位置与暂停状态。');
      } else {
        downloadReplayBlob(result.blob, result.fileName);
        showNotice('success', `已导出 ${result.fileName}`);
      }
    } catch (error) {
      setCurrentTime(savedTime);
      setPlaying(savedPlaying);
      if (error instanceof ReplayExportCancelledError || abortController.signal.aborted) {
        showNotice('info', '已取消视频导出，已恢复导出前的播放位置与暂停状态。');
      } else {
        showNotice('error', `视频导出失败：${error instanceof Error ? error.message : '发生未知错误，请稍后重试。'}`);
      }
    } finally {
      exportAbortRef.current = null;
      setExportProgress(null);
    }
  };

  const handleCancelExport = () => {
    exportAbortRef.current?.abort();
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
  const selectedCueForTimeline = selectedCueId ? (scenario.actionCues ?? []).find((c) => c.id === selectedCueId) : undefined;
  const selectedCueForPanel = selectedActor?.kind === 'player' && selectedCueForTimeline
    && (selectedCueForTimeline.actorId === selectedActor.id || selectedCueForTimeline.partnerId === selectedActor.id)
    ? selectedCueForTimeline
    : undefined;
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
          <div data-testid="app-toast" className={`notice ${noticeClass(notice.type)} mb-4`} role="status">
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
                  selectedCueId={selectedCueId}
                  onSetActorFacing={handleSetActorFacingLive}
                  onSetDiveTarget={handleSetDiveTargetLive}
                  onPreviewTime={handleScrub}
                  selectedBallSegmentIndex={activeSegIndex}
                  onSetFlightArcHeight={handleFlightArcHeightLive}
                  offlineReplayRef={offlineReplayRef}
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
                onChange={(event) => setScenario((previous) => ({ ...previous, title: event.target.value }), { coalesceKey: 'scenario-title' })}
                placeholder="例如：越位瞬间的跑位"
              />
              <label className="label mt-3" htmlFor="tactic-note">场景说明</label>
              <textarea
                id="tactic-note"
                className="textarea min-h-[70px]"
                rows={2}
                value={scenario.note}
                maxLength={TACTIC_LIMITS.maxNoteLength}
                onChange={(event) => setScenario((previous) => ({ ...previous, note: event.target.value }), { coalesceKey: 'scenario-note' })}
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
                  {selectedActor.kind === 'player' && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted" data-testid="actor-facing-row" data-facing-explicit={selectedActor.facing !== undefined ? 'true' : 'false'}>
                      <span>
                        身体朝向：<strong className="text-ink">{selectedActor.facing !== undefined ? '固定朝向' : '跟随移动方向'}</strong>
                        <span className="ml-1 text-[11px]">（拖球场圆环改朝向）</span>
                      </span>
                      {selectedActor.facing !== undefined && (
                        <button
                          type="button"
                          data-testid="reset-facing-auto"
                          className="inline-flex min-h-[36px] items-center rounded-md border border-line bg-white px-2.5 text-[11.5px] font-medium text-ink transition-colors hover:bg-mist"
                          onClick={() => handleResetActorFacing(selectedActor.id)}
                        >
                          重置为跟随移动
                        </button>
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
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <p className="text-[13px] font-semibold text-ink">动作片段 <span className="text-muted">· {relatedPlayerCues.length}</span></p>
                        <span className="text-[11px] text-muted">只复现表演，不改判罚</span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {selectedActor.isGoalkeeper ? (
                          <button type="button" className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-3 text-[12.5px] font-medium text-ink transition-colors hover:bg-mist" onClick={() => handleAddActionCue('goalkeeper-dive')}>
                            <ListPlus size={14} />
                            添加扑救
                          </button>
                        ) : (
                          <>
                            <button type="button" className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-3 text-[12.5px] font-medium text-ink transition-colors hover:bg-mist" onClick={() => handleAddActionCue('slide-tackle')}>
                              <ListPlus size={14} />
                              添加铲球
                            </button>
                            <button type="button" className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-3 text-[12.5px] font-medium text-ink transition-colors hover:bg-mist" onClick={() => handleAddActionCue('header-contest')}>
                              <ListPlus size={14} />
                              添加争顶
                            </button>
                          </>
                        )}
                      </div>
                      <p className="mt-2 text-[11px] leading-snug text-muted">① 点球员 → ② 球场拖圆环/箭头 → ③ 时间轴拖开始/接触/结束</p>
                      {cueInlineNotice && (
                        <div
                          role={cueInlineNotice.kind === 'error' ? 'alert' : 'status'}
                          data-testid="cue-inline-notice"
                          className={`mt-1.5 flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[11.5px] leading-snug ${
                            cueInlineNotice.kind === 'error' ? 'bg-[#fff3ee] text-[#9a2d22]' : 'bg-sky-50 text-sky-950'
                          }`}
                        >
                          <span className="min-w-0 flex-1">{cueInlineNotice.text}</span>
                          <button type="button" className="shrink-0 px-1 text-xs" aria-label="关闭动作提示" onClick={() => setCueInlineNotice(null)}>×</button>
                        </div>
                      )}

                      {relatedPlayerCues.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5" data-testid="cue-chips-list" role="group" aria-label="该球员的动作摘要芯片">
                          {relatedPlayerCues.map((cue) => {
                            const isSel = selectedCueId === cue.id;
                            const isExp = expandedCueId === cue.id;
                            const cr = contactReportMap.get(cue.id);
                            const needAttention = Boolean(cr && !cr.ok) || (cue.kind === 'goalkeeper-dive' && Boolean(resolveDiveDirection(scenario.actors.find((a) => a.id === cue.actorId) ?? selectedActor, cue).clamped));
                            const dotColor = cue.kind === 'slide-tackle' ? '#C49A15' : cue.kind === 'header-contest' ? '#2FB8A6' : '#6D3DF5';
                            return (
                              <button
                                key={cue.id}
                                type="button"
                                data-testid={`cue-chip-${cue.id}`}
                                data-cue-id={cue.id}
                                aria-pressed={isSel}
                                aria-expanded={isExp}
                                title="点击选中并展开/收起该动作简要设置"
                                onClick={() => {
                                  if (isSel) {
                                    setExpandedCueId(isExp ? null : cue.id);
                                  } else {
                                    setSelectedId(cue.actorId);
                                    setSelectedCueId(cue.id);
                                    setExpandedCueId(cue.id);
                                  }
                                }}
                                className={`inline-flex h-11 items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition-colors ${
                                  isSel ? 'border-[var(--theme-primary)] bg-[var(--theme-accent-soft)] text-ink ring-1 ring-[var(--theme-primary)]/40' : 'border-line bg-white text-ink hover:bg-mist'
                                }`}
                              >
                                <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: dotColor }} aria-hidden="true" />
                                <span>{cue.kind === 'slide-tackle' ? '铲球' : cue.kind === 'header-contest' ? (cue.partnerId ? '双人争顶' : '争顶') : '扑救'} {cue.startTime.toFixed(1)}–{cue.endTime.toFixed(1)}s</span>
                                {needAttention && (
                                  <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-amber-500 text-[10px] font-bold text-white" title="需要调整" aria-label="该动作需调整">!</span>
                                )}
                                <span className="text-[10px] text-muted" aria-hidden="true">{isExp ? '▾' : '▸'}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {selectedCueForPanel && (
                        <div className="mt-2 rounded-xl border border-[var(--theme-primary)]/35 bg-white p-2.5" data-testid="selected-cue-compact">
                          {(() => {
                            const cue = selectedCueForPanel;
                            const ownerActor = scenario.actors.find((a) => a.id === cue.actorId) ?? selectedActor;
                            const opponentCandidates = scenario.actors.filter(
                              (a) => a.kind === 'player' && !a.isGoalkeeper && a.id !== ownerActor.id && a.team !== ownerActor.team,
                            );
                            const partnerActor = cue.partnerId ? scenario.actors.find((a) => a.id === cue.partnerId) : undefined;
                            const isTouchId = cue.headerTouchId || cue.actorId;
                            const contactReport = contactReportMap.get(cue.id);
                            const diveInfo = cue.kind === 'goalkeeper-dive' ? resolveDiveDirection(ownerActor, cue) : null;
                            const showDiveSectorHint = cue.kind === 'goalkeeper-dive' && (Boolean(diveInfo?.clamped) || diveTargetNotice?.cueId === cue.id);

                            return (
                              <div>
                                <div className="flex flex-wrap items-center justify-between gap-1.5">
                                  <strong className="text-[12.5px] text-ink">
                                    {actionCueKindLabel(cue)}
                                    <span className="ml-1.5 font-normal text-muted">
                                      {cue.kind === 'slide-tackle'
                                        ? (cue.foot === 'left' ? '左脚' : '右脚')
                                        : cue.kind === 'goalkeeper-dive' && diveInfo
                                          ? `相对身体${facingRelativeLabel(diveInfo.relativeAngleRad)}`
                                          : partnerActor
                                            ? `双人（${toucherNameOf(cue, scenario)}触球）`
                                            : '单人'}
                                    </span>
                                  </strong>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      className="inline-flex h-11 items-center rounded-lg px-2.5 text-[12px] font-semibold text-[var(--theme-primary)] hover:bg-mist"
                                      onClick={() => { handleJumpToWaypoint(cue.contactTime); focusCueRegion(cue, cue.contactTime); }}
                                    >
                                      看接触帧
                                    </button>
                                    <button
                                      type="button"
                                      className="inline-flex h-11 items-center rounded-lg px-2 text-[12px] text-muted hover:bg-mist hover:text-ink"
                                      aria-expanded={expandedCueId === cue.id}
                                      onClick={() => setExpandedCueId(expandedCueId === cue.id ? null : cue.id)}
                                    >
                                      {expandedCueId === cue.id ? '收起' : '详情'}
                                    </button>
                                  </div>
                                </div>

                                {cue.kind === 'goalkeeper-dive' && (
                                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-testid={`dive-target-box-${cue.id}`}>
                                    <span className="text-[11.5px] text-muted">高度：</span>
                                    {([['low', '低'], ['mid', '中'], ['high', '高']] as const).map(([lv, label]) => (
                                      <button
                                        key={lv}
                                        type="button"
                                        data-testid={`dive-height-${cue.id}-${lv}`}
                                        aria-pressed={(cue.heightLevel ?? 'mid') === lv}
                                        className={`h-11 min-w-[48px] rounded-lg px-3 text-[12.5px] font-semibold transition-colors ${
                                          (cue.heightLevel ?? 'mid') === lv ? 'bg-[#6D3DF5] text-white' : 'border border-line bg-white text-ink hover:bg-mist'
                                        }`}
                                        onClick={() => handleEditCueVariant(cue, { heightLevel: lv })}
                                      >
                                        {label}
                                      </button>
                                    ))}
                                    <span className="ml-1 text-[11px] text-muted">拖球场蓝色箭头定扑救方向</span>
                                  </div>
                                )}

                                {cue.kind === 'slide-tackle' && (
                                  <div className="mt-1.5 flex items-center gap-1.5" role="group" aria-label={`铲球脚选择 ${cue.id}`}>
                                    <span className="text-[11.5px] text-muted">铲球脚：</span>
                                    {(['left', 'right'] as const).map((foot) => (
                                      <button
                                        key={foot}
                                        type="button"
                                        data-testid={`slide-foot-${foot}-${cue.id}`}
                                        aria-pressed={(cue.foot ?? 'right') === foot}
                                        className={`h-11 rounded-lg px-3 text-[12.5px] font-semibold ${
                                          (cue.foot ?? 'right') === foot ? 'bg-[#C49A15] text-white' : 'border border-line bg-white text-ink hover:bg-mist'
                                        }`}
                                        onClick={() => handleEditCueVariant(cue, { foot: foot as TacticSlideFoot })}
                                      >
                                        {foot === 'left' ? '左脚' : '右脚'}
                                      </button>
                                    ))}
                                  </div>
                                )}

                                {cue.kind === 'header-contest' && (
                                  <div className="mt-1.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                    <label className="flex items-center gap-1.5 text-[11.5px] text-muted">
                                      <span className="shrink-0">搭档</span>
                                      <select
                                        className="select !h-11 min-w-0 flex-1 text-[12px]"
                                        aria-label={`双人争顶搭档 ${cue.id}`}
                                        value={cue.partnerId ?? ''}
                                        onChange={(e) =>
                                          handleEditCueVariant(
                                            cue,
                                            e.target.value
                                              ? { partnerId: e.target.value, headerTouchId: cue.headerTouchId || cue.actorId }
                                              : { partnerId: undefined, headerTouchId: ownerActor.id },
                                          )
                                        }
                                      >
                                        <option value="">单人争顶</option>
                                        {opponentCandidates.map((opp) => (
                                          <option key={opp.id} value={opp.id}>{actorName(opp)}</option>
                                        ))}
                                      </select>
                                    </label>
                                    <label className="flex items-center gap-1.5 text-[11.5px] text-muted">
                                      <span className="shrink-0">触球者</span>
                                      <select
                                        className="select !h-11 min-w-0 flex-1 text-[12px]"
                                        aria-label={`头球触球者选择 ${cue.id}`}
                                        value={isTouchId}
                                        onChange={(e) => handleEditCueVariant(cue, { headerTouchId: e.target.value })}
                                      >
                                        <option value={ownerActor.id}>{actorName(ownerActor)}</option>
                                        {partnerActor && <option value={partnerActor.id}>{actorName(partnerActor)}（搭档）</option>}
                                      </select>
                                    </label>
                                  </div>
                                )}

                                {/* 情境提示：接触正常完全不占空间；只有错位/收拢/冲突时才显示一条可操作指引 */}
                                {contactReport && !contactReport.ok && (
                                  <div
                                    className="mt-1.5 flex items-center justify-between gap-2 rounded-md border border-[#efc4b8] bg-[#fff3ee] px-2 py-1.5 text-[11.5px] leading-snug text-[#9a2d22]"
                                    data-testid={`cue-contact-status-${cue.id}`}
                                    data-contact-ok="false"
                                    title={`${contactPointSemanticLabel(cue)}到球面的间隙`}
                                  >
                                    <span className="min-w-0 flex-1">
                                      {cue.kind === 'slide-tackle' ? '脚尖' : cue.kind === 'header-contest' ? '前额' : '手套'}离球 {contactReport.surfaceGapM.toFixed(2)}m：把球调到落点或改接触时刻。
                                    </span>
                                    <button
                                      type="button"
                                      className="shrink-0 rounded border border-[#d99a8f] bg-white px-2 py-1 font-semibold text-[#9a2d22]"
                                      onClick={() => { handleJumpToWaypoint(cue.contactTime); focusCueRegion(cue, cue.contactTime); }}
                                    >
                                      跳到接触
                                    </button>
                                  </div>
                                )}

                                {showDiveSectorHint && (
                                  <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded bg-amber-100/90 px-2 py-1.5 text-[11.5px] text-amber-950" data-testid={`dive-sector-hint-${cue.id}`}>
                                    <span className="min-w-0 flex-1">
                                      {diveTargetNotice?.cueId === cue.id ? diveTargetNotice.text : '目标落在身体背后，已收拢到自然侧前极限方向。'}
                                    </span>
                                    <button
                                      type="button"
                                      data-testid={`align-facing-dive-${cue.id}`}
                                      className="min-h-[40px] shrink-0 rounded border border-amber-800/40 bg-white px-2 font-semibold text-amber-950"
                                      onClick={() => handleAlignFacingToDive(cue)}
                                    >
                                      朝向对准
                                    </button>
                                  </div>
                                )}

                                {expandedCueId === cue.id && (
                                  <div className="mt-2 border-t border-line pt-2" data-testid={`cue-card-${cue.id}`}>
                                    <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted">
                                      <span>时段 {cue.startTime.toFixed(2)}–{cue.endTime.toFixed(2)}s，接触 {cue.contactTime.toFixed(2)}s</span>
                                    </div>
                                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                                      <button type="button" className="h-11 rounded-lg border border-line bg-white px-2.5 text-[12px] font-medium text-ink hover:bg-mist" onClick={() => { handleJumpToWaypoint(cue.startTime); focusCueRegion(cue, cue.startTime); }}>
                                        跳至开始
                                      </button>
                                      <button
                                        type="button"
                                        className="ml-auto inline-flex h-11 items-center gap-1 rounded-lg px-2.5 text-[12px] font-medium text-[#a52f27] hover:bg-[#fceeed]"
                                        aria-label={`删除动作 ${cue.id}`}
                                        onClick={() => handleDeleteCue(cue)}
                                      >
                                        <Trash2 size={13} />
                                        删除
                                      </button>
                                    </div>

                                    <details className="mt-2 rounded-lg border border-line bg-mist/40 px-2.5 py-1.5">
                                      <summary className="min-h-[36px] cursor-pointer py-1.5 text-[12px] font-semibold text-ink">高级设置（精确秒数、方向预设）</summary>
                                      <div className="mt-1 grid grid-cols-3 gap-1.5">
                                        <ActionNumberField
                                          value={cue.startTime}
                                          min={0}
                                          max={scenario.duration}
                                          label="开始(整体平移)"
                                          ariaLabel={`动作开始时间 ${cue.id}`}
                                          onCommit={(v) => handleEditCueTiming(cue, 'start', v)}
                                        />
                                        <ActionNumberField
                                          value={Number((cue.endTime - cue.startTime).toFixed(2))}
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
                                      {cue.kind === 'goalkeeper-dive' && (
                                        <div className="mt-2">
                                          <p className="mb-1 text-[11px] text-muted">方向预设（也可直接拖球场蓝色箭头）：</p>
                                          <div className="grid grid-cols-3 gap-1" role="group" aria-label={`扑救六向预设 ${cue.id}`}>
                                            {DIVE_BUTTONS.map((opt) => {
                                              const active = (cue.side ?? 'left') === opt.side && (cue.heightLevel ?? 'mid') === opt.heightLevel;
                                              return (
                                                <button
                                                  key={opt.label}
                                                  type="button"
                                                  aria-pressed={active}
                                                  aria-label={`扑救方向 ${opt.label} ${cue.id}`}
                                                  onClick={() => handleEditCueVariant(cue, { side: opt.side, heightLevel: opt.heightLevel })}
                                                  className={`h-11 rounded-md text-[12px] font-semibold transition-colors ${active ? 'bg-[#6D3DF5] text-white' : 'border border-line bg-white text-ink hover:bg-mist'}`}
                                                >
                                                  {opt.label}
                                                </button>
                                              );
                                            })}
                                          </div>
                                          {cue.diveTarget && (
                                            <button
                                              type="button"
                                              data-testid={`clear-dive-target-${cue.id}`}
                                              className="mt-1.5 min-h-[40px] rounded-md border border-line bg-white px-2 text-[11.5px] text-muted hover:text-ink"
                                              onClick={() => {
                                                const res = setActionCueDiveTarget(scenarioRef.current, cue.id, null);
                                                if (!res.error) setScenario(res.scenario);
                                              }}
                                            >
                                              清除世界方向向量（改回相对身体朝向）
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </details>
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  )}

                  {selectedActor.kind === 'ball' && activeSegFrom && activeSegTo && activeHeightWp && (
                    <div className="mt-3 border-t border-line pt-3" data-testid="ball-flight-panel">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[13px] font-semibold text-ink">球路段与空中传球</p>
                        <span className="text-[11px] text-muted">单位：物理米（球底离地）</span>
                      </div>
                      {ballSegmentCount > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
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
                                className={`h-11 rounded-lg px-3 text-[12px] font-medium transition-colors ${
                                  active ? 'bg-[var(--theme-primary)] text-cream' : 'border border-line bg-white text-ink hover:bg-mist'
                                }`}
                              >
                                段 {i + 1}{from.flight ? ' · 飞' : ''}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      <div className="mt-2 rounded-xl border border-line bg-white p-2.5">
                        <div className="flex rounded-lg bg-mist p-0.5" role="group" aria-label={`球路段滚动或飞行 ${activeSegIndex + 1}`}>
                          <button
                            type="button"
                            aria-pressed={!activeSegFrom.flight}
                            onClick={() => handleBallSegmentFlight(activeSegIndex, false)}
                            className={`h-11 flex-1 rounded-md text-[12.5px] font-semibold transition-colors ${
                              !activeSegFrom.flight ? 'bg-[var(--theme-primary)] text-cream' : 'text-muted hover:text-ink'
                            }`}
                          >
                            地面滚动
                          </button>
                          <button
                            type="button"
                            aria-pressed={activeSegFrom.flight === true}
                            onClick={() => handleBallSegmentFlight(activeSegIndex, true)}
                            className={`h-11 flex-1 rounded-md text-[12.5px] font-semibold transition-colors ${
                              activeSegFrom.flight ? 'bg-[var(--theme-primary)] text-cream' : 'text-muted hover:text-ink'
                            }`}
                          >
                            空中传球
                          </button>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 rounded-lg bg-mist/50 px-2.5 py-1.5 text-[12px] text-ink">
                          <span>
                            第 {activeSegIndex + 1} 段弧顶：
                            <strong data-testid="arc-live-value" className="tabular-nums text-[#7c5b00]">
                              {(activeSegFrom.flight
                                ? (activeSegFrom.arcHeight ?? defaultFlightArcHeight(scenario.mode, activeSegFrom, activeSegTo))
                                : defaultFlightArcHeight(scenario.mode, activeSegFrom, activeSegTo)).toFixed(2)} m
                            </strong>
                          </span>
                          <span className="text-[11px] text-muted">两端 {waypointHeight(activeSegFrom).toFixed(1)} / {waypointHeight(activeSegTo).toFixed(1)}m</span>
                        </div>
                        <p className="mt-1.5 text-[11.5px] leading-snug text-muted">
                          {activeSegFrom.flight
                            ? '直接上下拖动球场上的金色高度球调弧顶，标签实时回显高度。'
                            : '直接向上拖动球场上的金色高度球，即可把这一段拉成空中传球弧线。'}
                        </p>
                        {arcInlineNote && (
                          <p className="mt-1.5 rounded bg-sky-50 px-2 py-1 text-[11px] leading-snug text-sky-950" data-testid="arc-inline-note">{arcInlineNote}</p>
                        )}

                        <details className="mt-2 rounded-lg border border-line bg-mist/40 px-2.5 py-1.5">
                          <summary className="min-h-[36px] cursor-pointer py-1.5 text-[12px] font-semibold text-ink">高级设置（精确高度数值）</summary>
                          <div className="mt-1 space-y-2">
                            <ActionNumberField
                              value={activeSegFrom.flight
                                ? (activeSegFrom.arcHeight ?? defaultFlightArcHeight(scenario.mode, activeSegFrom, activeSegTo))
                                : defaultFlightArcHeight(scenario.mode, activeSegFrom, activeSegTo)}
                              min={0.2}
                              max={TACTIC_LIMITS.maxBallHeight}
                              step={0.2}
                              label={`第 ${activeSegIndex + 1} 段弧顶高度 (m)`}
                              ariaLabel={`第 ${activeSegIndex + 1} 段弧顶高度`}
                              onCommit={(v) => handleBallSegmentArcHeight(activeSegIndex, v)}
                            />
                            <div className="flex flex-wrap items-end gap-2">
                              <label className="min-w-0 flex-1 text-[11px] text-muted">
                                <span className="mb-1 block">选择足球关键帧</span>
                                <select
                                  className="select !h-11 w-full text-[12px]"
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
                              <div className="w-[130px] shrink-0">
                                <ActionNumberField
                                  value={waypointHeight(activeHeightWp)}
                                  min={0}
                                  max={TACTIC_LIMITS.maxBallHeight}
                                  step={0.2}
                                  label="关键帧离地 (m)"
                                  ariaLabel="足球关键帧离地高度"
                                  onCommit={(v) => handleBallWaypointHeight(activeHeightWp.t, v)}
                                />
                              </div>
                            </div>
                            <p className="text-[10.5px] leading-snug text-muted">地面滚动要求两端离地 0m；切回地面需先将两端离地高度归零。</p>
                          </div>
                        </details>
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
                          onClick={() => handleSelectActorFromList(actor)}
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
                <button
                  type="button"
                  data-testid="undo-button"
                  aria-label="撤销上一次操作"
                  title="撤销上一次操作（快捷键 Ctrl/⌘+Z）"
                  disabled={undoStack.length === 0}
                  onClick={handleUndo}
                  className="inline-flex h-11 shrink-0 items-center gap-1 rounded-xl border border-line bg-white px-2.5 text-[12.5px] font-medium text-ink transition-colors hover:bg-mist disabled:cursor-not-allowed disabled:opacity-40 sm:h-10"
                >
                  <RotateCcw size={14} />
                  撤销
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
                        aria-pressed={selectedCueId === cue.id}
                        className={`absolute overflow-hidden rounded-md border text-[11px] font-semibold text-ink shadow-sm transition-transform hover:brightness-105 ${selectedCueId === cue.id ? 'ring-2 ring-[#0d2b22]' : ''} ${bg}`}
                        style={{ left: item.leftPx, width: item.widthPx, top: item.topPx, height: item.heightPx }}
                        title={`${actionCueKindLabel(cue)}（第 ${item.lane + 1} 轨）：${cue.startTime.toFixed(2)}s 开始，${cue.contactTime.toFixed(2)}s 接触，${cue.endTime.toFixed(2)}s 结束；点击跳到接触时刻并聚焦镜头`}
                        aria-label={`时间轴动作标记 ${actionCueKindLabel(cue)} 接触时刻 ${cue.contactTime}s`}
                        onClick={() => {
                          setSelectedId(cue.actorId);
                          setSelectedCueId(cue.id);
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
                {selectedCueForTimeline && (
                  <div className="mt-2.5 rounded-xl border border-line bg-white px-2.5 pb-1.5 pt-2" data-testid="timeline-cue-time-sliders">
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[11.5px] text-muted">
                      <span>已选动作：<strong className="text-ink">{actionCueKindLabel(selectedCueForTimeline)}</strong>（拖动滑块改时间）</span>
                      <span className="tabular-nums font-semibold text-ink">{selectedCueForTimeline.startTime.toFixed(2)}–{selectedCueForTimeline.endTime.toFixed(2)}s</span>
                    </div>
                    <div className="mt-1 grid grid-cols-3 gap-2">
                      {([
                        { part: 'start', label: '开始', val: selectedCueForTimeline.startTime, min: 0, max: scenario.duration, aria: `拖动调整开始时间 ${selectedCueForTimeline.id}` },
                        { part: 'contact', label: '接触', val: selectedCueForTimeline.contactTime, min: 0, max: scenario.duration, aria: `拖动调整接触时间 ${selectedCueForTimeline.id}` },
                        { part: 'end', label: '结束', val: selectedCueForTimeline.endTime, min: 0, max: scenario.duration, aria: `拖动调整结束时间 ${selectedCueForTimeline.id}` },
                      ] as const).map((item) => (
                        <label key={item.part} className="flex min-w-0 flex-col rounded-md bg-mist/40 px-1.5 text-[11px] font-medium text-muted">
                          <span className="flex items-baseline justify-between gap-0.5 pt-0.5 text-[10.5px]">
                            <span>{item.label}</span>
                          </span>
                          <strong className="-mt-0.5 tabular-nums text-[11.5px] text-ink">{item.val.toFixed(2)}s</strong>
                          <input
                            type="range"
                            min={item.min}
                            max={item.max}
                            step={0.01}
                            value={item.val}
                            aria-label={item.aria}
                            className="h-11 w-full cursor-pointer accent-[var(--theme-primary)]"
                            onChange={(event) => handleCueTimelineRange(selectedCueForTimeline, item.part, Number(event.target.value))}
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className="card order-4 p-4" data-testid="save-export-section">
              <div className="flex items-center justify-between gap-3">
                <p className="eyebrow text-grass">CLOUD &amp; FILE · 保存与导出</p>
                {user && <span className="chip chip-forest">{user.displayName}</span>}
              </div>
              <p className="mt-2 text-[12px] leading-relaxed text-muted">
                修改会自动保存在本机草稿；保存到云端或导出 MP4 需先登录账户（导出完整播放一遍）。
              </p>
              {authLoading && <p className="mt-3 text-[12.5px] text-muted">正在读取登录状态…</p>}

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  ref={saveCloudBtnRef}
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void handleSaveCloud()}
                  disabled={cloudBusy || exportProgress !== null}
                  data-testid="save-cloud-button"
                >
                  <CloudUpload size={14} />
                  {cloudBusy ? '保存中…' : '保存到云端'}
                </button>
                <button
                  ref={exportVideoBtnRef}
                  type="button"
                  className={secondaryButtonClass}
                  onClick={() => void handleExportVideo()}
                  disabled={exportProgress !== null || cloudBusy}
                  data-testid="export-video-button"
                >
                  <Download size={14} />
                  {exportProgress !== null ? <span ref={exportProgressBtnLabelRef}>导出中…</span> : '导出视频（MP4）'}
                </button>
                {user && currentSavedId && <span className="text-[12px] text-muted">已关联云端演示</span>}
              </div>

              {exportProgress !== null && (
                <div className="mt-2.5 space-y-1.5" role="status" aria-live="polite" data-testid="export-progress-panel">
                  <div className="flex items-center justify-between gap-2 text-[12px] text-muted">
                    <span>正在生成 MP4 视频，可随时取消</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={handleCancelExport}
                      aria-label="取消视频导出"
                      data-testid="cancel-export-button"
                    >
                      取消
                    </button>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-mist" aria-hidden="true">
                    <div
                      ref={exportProgressFillRef}
                      className="h-full rounded-full bg-[var(--theme-primary)] transition-all duration-150"
                      style={{ width: '0%' }}
                    />
                  </div>
                </div>
              )}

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
              <AccountGateDialog
                open={authGateAction !== null}
                action={authGateAction}
                onClose={closeAuthGate}
                returnFocusRef={authGateReturnFocusRef}
                onNavigateToAuth={syncDraftBeforeAuthNavigation}
              />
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
              调整速度、循环播放或拖动时间轴复现场景。本机自动保存照常可用；保存到云端或导出 MP4 需先登录账户。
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


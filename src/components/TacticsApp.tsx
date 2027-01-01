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
import TacticsCanvas, { type TacticsTool } from './TacticsCanvas';
import { BackendBadge, DemoStrip } from './ui';
import { backendMode } from '@/lib/backend';
import {
  TACTIC_DRAFT_STORAGE_KEY,
  TACTIC_LIMITS,
  actorPointAt,
  addPlayerAt,
  createEmptyScenario,
  createSampleScenario,
  formatTacticTime,
  moveWaypoint,
  normalizeTacticScenario,
  parseTacticScenarioJson,
  placeBallAt,
  removeActor,
  removeWaypoint,
  rescaleScenario,
  resetActorPath,
  serializeTacticScenario,
  setActorGoalkeeper,
  setScenarioDuration,
  tacticTeamColor,
  updateActorAtTime,
  upsertWaypoint,
  type StoredTacticScenario,
  type TacticActor,
  type TacticPoint,
  type TacticScenario,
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
  const [notice, setNotice] = useState<Notice | null>(null);
  const [localSavedAt, setLocalSavedAt] = useState<Date | null>(null);
  const [currentSavedId, setCurrentSavedId] = useState<string | null>(null);
  const [cloudList, setCloudList] = useState<StoredTacticScenario[]>([]);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudListBusy, setCloudListBusy] = useState(false);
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
    if (!hydrated) return;
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(TACTIC_DRAFT_STORAGE_KEY, serializeTacticScenario(scenario));
        setLocalSavedAt(new Date());
      } catch {
        setNotice({ type: 'error', text: '本机草稿保存失败，可能是浏览器存储空间不足。' });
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

  const switchMode = (mode: TacticScenario['mode']) => {
    if (mode === scenario.mode) return;
    setPlaying(false);
    setCurrentTime(0);
    setScenario((previous) => rescaleScenario(previous, mode));
    showNotice('info', `已切换到${mode === 'futsal' ? '五人制' : '十一人制'}，场上站位已按新场地比例缩放。`);
  };

  const handleSelectActor = (id: string | null) => {
    setSelectedId(id);
    if (id) setTool('select');
  };

  const handleMoveActor = (id: string, point: TacticPoint) => {
    setPlaying(false);
    setScenario((previous) => updateActorAtTime(previous, id, point, currentTime));
  };

  const handleMoveWaypoint = (id: string, time: number, point: TacticPoint) => {
    setPlaying(false);
    setScenario((previous) => ({
      ...previous,
      actors: previous.actors.map((actor) =>
        actor.id === id ? moveWaypoint(actor, time, point, previous.mode) : actor,
      ),
    }));
    showNotice('success', `已调整 ${formatTacticTime(time)} 的轨迹位置。`);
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
    setScenario((previous) => setActorGoalkeeper(previous, selectedActor.id, isGoalkeeper));
    showNotice(
      'info',
      isGoalkeeper
        ? `已将 ${actorName(selectedActor)} 设为守门员：使用专属球衣配色、门将手套与球袜，队伍归属和轨迹保持不变。`
        : `已将 ${actorName(selectedActor)} 恢复为场上球员身份。`,
    );
  };

  const handleDeleteSelected = () => {
    if (!selectedActor) return;
    setScenario((previous) => removeActor(previous, selectedActor.id));
    setSelectedId(null);
    setTool('select');
    showNotice('success', `已删除${actorName(selectedActor)}。`);
  };

  const handleResetPath = () => {
    if (!selectedActor) return;
    setScenario((previous) => ({
      ...previous,
      actors: previous.actors.map((actor) =>
        actor.id === selectedActor.id
          ? resetActorPath(actor, currentTime, previous.duration)
          : actor,
      ),
    }));
    showNotice('info', '已清除该对象的其他关键帧，只保留当前时刻的位置。');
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
        actor.id === selectedActor.id ? removeWaypoint(actor, time) : actor,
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

  const handleDurationChange = (value: string) => {
    const next = Number(value);
    if (!Number.isFinite(next)) return;
    const updated = setScenarioDuration(scenario, next);
    setScenario(updated);
    setCurrentTime((time) => Math.min(time, updated.duration));
    setPlaying(false);
  };

  const handleModeScenario = (kind: 'sample' | 'empty') => {
    const next = kind === 'sample' ? createSampleScenario(scenario.mode) : createEmptyScenario(scenario.mode);
    setPlaying(false);
    setCurrentTime(0);
    setScenario(next);
    setSelectedId(next.actors[0]?.id ?? null);
    setCurrentSavedId(null);
    setTool('select');
    showNotice('info', kind === 'sample' ? '已载入示例场景。' : '已新建空白场景。');
  };

  const handleSaveCloud = async () => {
    if (!user) {
      showNotice('info', '请先登录，登录后可以把演示保存到云端；当前修改仍会自动保存在本机。');
      return;
    }
    setCloudBusy(true);
    try {
      const normalized = normalizeTacticScenario(scenario);
      const saved = currentSavedId
        ? await updateCloudTactic(currentSavedId, normalized, user.id)
        : await createCloudTactic(normalized, user.id);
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
    const loaded = normalizeTacticScenario(item);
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
    } catch {
      showNotice('error', '导出失败，请稍后重试。');
    }
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const imported = parseTacticScenarioJson(text);
      setPlaying(false);
      setCurrentTime(0);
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
                    {selectedActor.waypoints.map((waypoint) => (
                      <span
                        key={waypoint.t}
                        className="inline-flex h-7 items-center gap-0.5 rounded-full border border-line bg-white pr-1 text-[11.5px] font-medium text-ink"
                      >
                        <button
                          type="button"
                          className="inline-flex h-7 items-center rounded-full px-2.5 transition-colors hover:bg-mist"
                          onClick={() => handleJumpToWaypoint(waypoint.t)}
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
              <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                <label className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-[12px] text-muted" htmlFor="tactic-duration">
                  演示时长
                  <input
                    id="tactic-duration"
                    type="number"
                    min={TACTIC_LIMITS.minDuration}
                    max={TACTIC_LIMITS.maxDuration}
                    step={1}
                    value={Math.round(scenario.duration)}
                    onChange={(event) => handleDurationChange(event.target.value)}
                    className="input !h-9 !w-[76px] !px-2 text-center"
                  />
                  秒
                </label>
                <span className="text-[11.5px] leading-snug text-muted">拖动时间轴后可继续调整站位</span>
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


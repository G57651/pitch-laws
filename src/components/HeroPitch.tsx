import { useEffect, useId, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import PitchSvg from './PitchSvg';
import PitchStage from './PitchStage';
import type { LawMode, ModeChapters } from '@/lib/types';
import { chapterHref } from '@/lib/chapters';

export default function HeroPitch({ modes, compact = false }: { modes: ModeChapters[]; compact?: boolean }) {
  const instanceId = useId();
  const [mode, setMode] = useState<LawMode>('11');
  const [selected, setSelected] = useState(11);

  const group = modes.find((item) => item.mode === mode) ?? modes[0];
  const chapter = group.chapters.find((item) => item.number === selected) ?? group.chapters[0];

  const switchMode = (next: LawMode) => {
    setMode(next);
    setSelected(next === 'futsal' ? 13 : 11);
    document.documentElement.setAttribute('data-mode', next);
    window.dispatchEvent(new CustomEvent('pitchlaws:hero-mode', { detail: { mode: next, instanceId } }));
  };

  useEffect(() => {
    const onModeChange = (event: Event) => {
      const detail = (event as CustomEvent<{ mode: LawMode; instanceId: string }>).detail;
      if (detail.instanceId === instanceId) return;
      setMode(detail.mode);
      setSelected(detail.mode === 'futsal' ? 13 : 11);
    };
    window.addEventListener('pitchlaws:hero-mode', onModeChange);
    return () => window.removeEventListener('pitchlaws:hero-mode', onModeChange);
  }, [instanceId]);

  return (
    <div
      className={`hero-index-card rounded-[26px] border bg-white/[0.06] ${compact ? 'p-2.5' : 'p-3 shadow-[0_30px_80px_-40px_rgba(0,0,0,0.8)] sm:p-4'} ${mode === 'futsal' ? 'is-futsal' : ''}`}
      data-mode={mode}
    >
      <div className={`flex flex-wrap items-start justify-between gap-3 px-1.5 ${compact ? 'pb-2 pt-0.5' : 'pb-3 pt-1'}`}>
        <div>
          <p className="eyebrow text-cream/55">Competition Rules Index · 竞赛规则索引</p>
          <p className={`mt-1.5 font-medium text-cream/85 ${compact ? 'text-[12px]' : 'text-[13.5px]'}`}>
            点击球场上的编号，快速定位对应规则章节
          </p>
        </div>
        <div
          role="tablist"
          aria-label="切换赛制"
          className="flex rounded-full border border-cream/15 bg-black/25 p-1"
        >
          {modes.map((item) => {
            const active = item.mode === mode;
            const activeClass =
              item.mode === 'futsal' ? 'bg-court-teal text-court-deep' : 'bg-card-yellow text-forest-deep';
            return (
              <button
                key={item.mode}
                type="button"
                role="tab"
                aria-selected={active}
                className={`h-8 rounded-full px-3.5 text-[13px] font-semibold transition-colors ${
                  active ? activeClass : 'text-cream/70 hover:text-cream'
                }`}
                onClick={() => switchMode(item.mode)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      <PitchStage>
        <PitchSvg
          mode={mode}
          selected={selected}
          onSelect={setSelected}
          onHover={setSelected}
          highlight
          compact={compact}
        />
      </PitchStage>

      {chapter && (
        <div
          key={`${mode}-${chapter.slug}`}
          className={`anim-pop mt-3 flex flex-col justify-between gap-4 rounded-2xl border border-cream/10 bg-[#041a13]/75 ${compact ? 'p-3' : 'p-4 sm:flex-row sm:items-center'}`}
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow text-card-yellow" style={mode === 'futsal' ? { color: 'var(--color-court-teal)' } : undefined}>
                LAW {String(chapter.number).padStart(2, '0')} · {group.english}
              </span>
              {chapter.newRulesCount > 0 && (
                <span className="chip chip-on-dark !h-5 !text-[11px]">新规 {chapter.newRulesCount} 条</span>
              )}
            </div>
            <h3 className={`mt-1.5 font-bold text-cream ${compact ? 'text-[16px]' : 'text-[19px]'}`}>{chapter.title}</h3>
            <p className={`mt-1 line-clamp-2 max-w-xl leading-relaxed text-cream/70 ${compact ? 'text-[12px]' : 'text-[13px]'}`}>
              {chapter.summary}
            </p>
          </div>
          <a
            href={chapterHref(mode, chapter.slug)}
            className={`btn btn-sm shrink-0 self-start ${compact ? '' : 'sm:self-center'} ${
              mode === 'futsal' ? 'btn-teal' : 'btn-accent'
            }`}
          >
            阅读本章
            <ArrowRight size={15} />
          </a>
        </div>
      )}
    </div>
  );
}

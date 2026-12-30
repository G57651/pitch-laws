import { useState } from 'react';
import { ArrowRight, BookOpen, Compass } from 'lucide-react';
import PitchSvg from './PitchSvg';
import PitchStage from './PitchStage';
import type { LawMode, ModeChapters } from '@/lib/types';
import { chapterHref } from '@/lib/chapters';

export default function LawMap({ modes, mode }: { modes: ModeChapters[]; mode: LawMode }) {
  const group = modes.find((item) => item.mode === mode) ?? modes[0];
  const [selected, setSelected] = useState(mode === 'futsal' ? 13 : 11);
  const chapter = group.chapters.find((item) => item.number === selected) ?? group.chapters[0];

  const accent = mode === 'futsal' ? '#ff8a3d' : '#f2c230';
  const accentInk = mode === 'futsal' ? '#231106' : '#0b2a20';
  const activeSpot = group.chapters.find((item) => item.number === selected);

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
      <div
        className={`rounded-[24px] border border-cream/10 p-3 text-cream sm:p-4 mood-${mode}`}
        style={{ backgroundColor: 'var(--mood-bg)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-1.5 pb-3 pt-1">
          <div>
            <p className="eyebrow text-cream/55">Competition Rules Index · 竞赛规则索引</p>
            <p className="mt-1 text-[13px] font-medium text-cream/80">
              {mode === 'futsal'
                ? '点击球场上的编号查看对应章节：从场地图标 14 开始理解 6 米罚球点'
                : '点击球场上的编号查看对应章节：例如 11 越位、14 罚球点球'}
            </p>
          </div>
          <span className="chip chip-on-dark !h-6">
            <BookOpen size={12} />
            {group.chapters.length} 章
          </span>
        </div>

        <PitchStage>
          <PitchSvg mode={mode} selected={selected} onSelect={setSelected} onHover={setSelected} highlight />
        </PitchStage>

        {activeSpot && (
          <div
            className="pitch-location mx-1.5 flex items-center gap-2 rounded-xl border px-3 py-2 text-[12.5px]"
            style={{ borderColor: `${accent}44` }}
          >
            <Compass size={14} style={{ color: accent }} aria-hidden="true" />
            <span className="text-cream/55">球场定位</span>
            <strong className="text-cream">
              LAW {String(activeSpot.number).padStart(2, '0')} · {activeSpot.title}
            </strong>
          </div>
        )}

        <div className="flex flex-wrap gap-1.5 px-1 pb-1 pt-3" role="group" aria-label="按章节编号选择">
          {group.chapters.map((item) => {
            const active = item.number === selected;
            return (
              <button
                key={item.slug}
                type="button"
                aria-label={`第 ${item.number} 章 ${item.title}`}
                aria-pressed={active}
                onClick={() => setSelected(item.number)}
                className={`h-7 w-7 rounded-lg font-display text-[15px] font-bold transition-colors ${
                  active ? '' : 'bg-cream/10 text-cream/75 hover:bg-cream/20 hover:text-cream'
                }`}
                style={active ? { backgroundColor: accent, color: accentInk } : undefined}
              >
                {item.number}
              </button>
            );
          })}
        </div>
        <p className="px-1 pb-1 pt-2 text-[11px] text-cream/45">示意图仅用于章节定位，非精确比例</p>
      </div>

      <div className="card sticky top-[84px] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="eyebrow text-grass">LAW {String(chapter.number).padStart(2, '0')}</span>
          {chapter.newRulesCount > 0 && <span className="chip chip-yellow">2026/27 新规 {chapter.newRulesCount} 条</span>}
        </div>
        <h3 className="cn-title mt-2 text-[26px] text-ink">{chapter.title}</h3>
        <p className="mt-3 text-[14.5px] leading-relaxed text-[#46564d]">{chapter.summary}</p>

        <div className="mt-4 flex flex-wrap gap-1.5">
          {chapter.tags.map((tag) => (
            <span key={tag} className="chip">
              {tag}
            </span>
          ))}
        </div>

        <a
          href={chapterHref(mode, chapter.slug)}
          className={`btn btn-block mt-5 ${mode === 'futsal' ? 'btn-teal' : 'btn-primary'}`}
        >
          阅读第 {chapter.number} 章
          <ArrowRight size={16} />
        </a>

        <div className="mt-4 flex items-center justify-between border-t border-line pt-3 text-xs text-muted">
          <span>约 {chapter.readMinutes} 分钟读完</span>
          <span>
            {group.label} · {chapter.number} / {group.chapters.length}
          </span>
        </div>
      </div>
    </div>
  );
}

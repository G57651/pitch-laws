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
    <div className="mx-auto max-w-[1160px]">
      <div
        className={`rounded-[24px] border border-cream/10 p-3 text-cream sm:p-4 sm:px-5 mood-${mode}`}
        style={{ backgroundColor: 'var(--mood-bg)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-1.5 pb-3 pt-1">
          <div>
            <p className="eyebrow text-cream/65">Competition Rules Index · 竞赛规则索引</p>
            <p className="mt-1 text-[13px] font-medium text-cream/80">
              {mode === 'futsal'
                ? '点击球场上的编号查看对应章节与本章目录：从场地图标 14 开始理解 6 米罚球点'
                : '点击球场上的编号查看对应章节与本章目录：例如 11 越位、14 罚球点球'}
            </p>
          </div>
          <span className="chip chip-on-dark !h-6">
            <BookOpen size={12} />
            {group.chapters.length} 章
          </span>
        </div>

        <div className="lawmap-grid grid gap-5 md:grid-cols-[minmax(0,1.12fr)_minmax(0,0.88fr)] md:gap-6">
          <div className="min-w-0">
            <PitchStage>
              <PitchSvg mode={mode} selected={selected} onSelect={setSelected} onHover={setSelected} highlight />
            </PitchStage>

            <div className="flex flex-wrap gap-1.5 px-1 pb-1 pt-2" role="group" aria-label="按章节编号选择">
              {group.chapters.map((item) => {
                const active = item.number === selected;
                return (
                  <button
                    key={item.slug}
                    type="button"
                    aria-label={`第 ${item.number} 章 ${item.title}`}
                    aria-pressed={active}
                    onClick={() => setSelected(item.number)}
                    className={`lawmap-num h-7 w-7 rounded-lg font-display text-[15px] font-bold transition-colors ${
                      active ? '' : 'bg-cream/10 text-cream/75 hover:bg-cream/20 hover:text-cream'
                    }`}
                    style={active ? { backgroundColor: accent, color: accentInk } : undefined}
                  >
                    {item.number}
                  </button>
                );
              })}
            </div>
            <p className="px-1 pb-1 pt-2 text-[11px] text-cream/65">示意图仅用于章节定位，非精确比例</p>
          </div>

          {activeSpot && (
            <div key={`${mode}-${chapter.slug}`} className="lawmap-detail pitch-location anim-pop min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Compass size={15} style={{ color: accent }} aria-hidden="true" />
                  <span className="eyebrow" style={{ color: accent }}>
                    LAW {String(chapter.number).padStart(2, '0')} · {group.label}
                  </span>
                  {chapter.newRulesCount > 0 && (
                    <span className="chip chip-on-dark !h-5 !text-[11px]">2026/27 新规 {chapter.newRulesCount} 条</span>
                  )}
                </div>
                <span className="text-[12px] text-cream/65">约 {chapter.readMinutes} 分钟读完</span>
              </div>
              <h2 className="cn-title mt-2 text-[22px] text-cream sm:text-[25px]">{chapter.title}</h2>
              <p className="mt-1.5 text-[14px] leading-relaxed text-cream/75">{chapter.summary}</p>

              {chapter.sections.length > 0 && (
                <div className="mt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="eyebrow text-cream/65">本章目录 · {chapter.sections.length} 节</p>
                    <span className="text-[11.5px] text-cream/65">点击小节直达原文位置</span>
                  </div>
                  <div className={`lawmap-toc mt-2 grid gap-0.5${chapter.sections.length >= 10 ? ' lawmap-toc--dense' : ''}`}>
                    {chapter.sections.map((section, index) => (
                      <a
                        key={section.id}
                        href={chapterHref(mode, chapter.slug, section.id)}
                        className="flex items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] leading-snug text-cream/80 transition-colors hover:bg-cream/10 hover:text-cream"
                      >
                        <span
                          className="mt-0.5 w-4 shrink-0 font-display text-[12px] font-bold tracking-[0.06em]"
                          style={{ color: accent }}
                        >
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <span className="min-w-0">{section.title}</span>
                      </a>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-1.5">
                  {chapter.tags.map((tag) => (
                    <span key={tag} className="chip chip-on-dark !h-6">
                      {tag}
                    </span>
                  ))}
                </div>
                <a
                  href={chapterHref(mode, chapter.slug)}
                  className={`btn btn-sm shrink-0 ${mode === 'futsal' ? 'btn-teal' : 'btn-accent'}`}
                >
                  阅读第 {chapter.number} 章
                  <ArrowRight size={15} />
                </a>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

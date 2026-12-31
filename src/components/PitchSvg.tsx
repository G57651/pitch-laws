import { useId, useRef } from 'react';
import type { LawMode } from '@/lib/types';
import { LAW_SPOTS, type LawSpot } from '@/data/law-map';

interface PitchSvgProps {
  mode: LawMode;
  selected?: number | null;
  onSelect?: (number: number) => void;
  onHover?: (number: number) => void;
  spots?: LawSpot[];
  showSpots?: boolean;
  highlight?: boolean;
  compact?: boolean;
  className?: string;
}

export default function PitchSvg({
  mode,
  selected = null,
  onSelect,
  onHover,
  spots,
  showSpots = true,
  highlight = false,
  compact = false,
  className = '',
}: PitchSvgProps) {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9]/g, '');
  const activeSpots = spots ?? LAW_SPOTS[mode];
  const isFutsal = mode === 'futsal';
  const activeSpot = selected != null ? activeSpots.find((spot) => spot.number === selected) : undefined;
  const svgRef = useRef<SVGSVGElement>(null);
  const interactive = Boolean(showSpots && onSelect);
  const focusNumber = activeSpot?.number ?? activeSpots[0]?.number;

  const zone =
    highlight && activeSpot ? { cx: activeSpot.x, cy: activeSpot.y, r: activeSpot.number === 8 ? 52 : 42 } : null;

  return (
    <div className={`pitch-board ${className}`} data-mode={mode}>
      <svg
        ref={svgRef}
        viewBox="0 0 680 440"
        className="pitch-svg"
        role={interactive ? 'group' : 'img'}
        aria-label={isFutsal ? '五人制球场规则地图' : '十一人制足球场规则地图'}
        onClick={
          showSpots && onSelect
            ? (event) => {
                if ((event.target as Element).closest?.('.pitch-spot')) return;
                const rect = event.currentTarget.getBoundingClientRect();
                if (!rect.width || !rect.height) return;

                let nearest: LawSpot | null = null;
                let nearestDistance = window.matchMedia('(pointer: coarse)').matches ? 44 : 28;
                for (const spot of activeSpots) {
                  const spotX = rect.left + (spot.x / 680) * rect.width;
                  const spotY = rect.top + (spot.y / 440) * rect.height;
                  const distance = Math.hypot(event.clientX - spotX, event.clientY - spotY);
                  if (distance < nearestDistance) {
                    nearest = spot;
                    nearestDistance = distance;
                  }
                }
                if (nearest) onSelect(nearest.number);
              }
            : undefined
        }
      >
        <defs>
          <clipPath id={`field-clip-${uid}`}>
            <rect x="40" y="40" width="600" height="360" rx="1.5" />
          </clipPath>
        </defs>

        <rect x="0" y="0" width="680" height="440" rx="18" fill="var(--pitch-board-bg)" />

        <g clipPath={`url(#field-clip-${uid})`}>
          <rect x="40" y="40" width="600" height="360" fill="var(--pitch-fill)" />
          {Array.from({ length: 10 }).map((_, i) =>
            i % 2 === 0 ? (
              <rect
                key={i}
                x={40 + i * 60}
                y="40"
                width="60"
                height="360"
                fill="var(--pitch-fill-2)"
                opacity="0.7"
              />
            ) : null,
          )}
          {zone && (
            <g key={`zone-${mode}-${selected}`} className="pitch-zone">
              <circle cx={zone.cx} cy={zone.cy} r={zone.r} className="pitch-zone-glow" />
              <circle cx={zone.cx} cy={zone.cy} r={zone.r * 0.62} className="pitch-zone-ring" />
            </g>
          )}
          <rect x="40" y="40" width="600" height="360" fill="none" stroke="var(--pitch-line)" strokeWidth="1.6" />
        </g>

        <g fill="none" stroke="var(--pitch-line)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
          {isFutsal ? (
            <>
              {/* 中线、中圈 */}
              <line x1="340" y1="40" x2="340" y2="400" />
              <circle cx="340" cy="220" r="44" />
              <circle cx="340" cy="220" r="2.4" fill="var(--pitch-line)" stroke="none" />
              {/* 罚球区：以门柱为圆心的 6 米圆弧 + 3.16 米连接线 */}
              <path d="M 40 107.5 A 90 90 0 0 1 126.8 197.5 L 126.8 242.5 A 90 90 0 0 1 40 332.5" />
              <path d="M 640 107.5 A 90 90 0 0 0 553.2 197.5 L 553.2 242.5 A 90 90 0 0 0 640 332.5" />
              {/* 6 米罚球点与 10 米第二罚球点 */}
              <circle cx="130" cy="220" r="2.6" fill="var(--pitch-line)" stroke="none" />
              <circle cx="190" cy="220" r="3.2" />
              <circle cx="550" cy="220" r="2.6" fill="var(--pitch-line)" stroke="none" />
              <circle cx="490" cy="220" r="3.2" />
              {/* 球门 */}
              <rect x="28" y="197.5" width="12" height="45" strokeWidth="2" />
              <rect x="640" y="197.5" width="12" height="45" strokeWidth="2" />
              {/* 换人区 */}
              <line x1="200" y1="400" x2="275" y2="400" stroke="var(--spot-bg)" strokeWidth="3.5" />
            </>
          ) : (
            <>
              {/* 中线、中圈 */}
              <line x1="340" y1="40" x2="340" y2="400" />
              <circle cx="340" cy="220" r="52" />
              <circle cx="340" cy="220" r="2.4" fill="var(--pitch-line)" stroke="none" />
              {/* 罚球区、球门区、罚球点与罚球区弧 */}
              <rect x="40" y="114" width="94" height="212" />
              <rect x="546" y="114" width="94" height="212" />
              <rect x="40" y="172" width="31" height="96" />
              <rect x="609" y="172" width="31" height="96" />
              <circle cx="103" cy="220" r="2.6" fill="var(--pitch-line)" stroke="none" />
              <circle cx="577" cy="220" r="2.6" fill="var(--pitch-line)" stroke="none" />
              <path d="M 134 177.9 A 52.3 52.3 0 0 1 134 262.1" />
              <path d="M 546 177.9 A 52.3 52.3 0 0 0 546 262.1" />
              {/* 球门 */}
              <rect x="28" y="199" width="12" height="42" strokeWidth="2" />
              <rect x="640" y="199" width="12" height="42" strokeWidth="2" />
            </>
          )}

          {/* 角球弧 */}
          <path d="M 47 40 A 7 7 0 0 1 40 47" />
          <path d="M 640 47 A 7 7 0 0 1 633 40" />
          <path d="M 40 393 A 7 7 0 0 1 47 400" />
          <path d="M 633 400 A 7 7 0 0 1 640 393" />
        </g>

        {showSpots && (
          <g>
            {activeSpots.map((spot) => {
              const active = selected === spot.number;
              return (
                <g
                  key={spot.number}
                  data-spot={spot.number}
                  className={`pitch-spot${active ? ' is-active' : ''}${interactive ? '' : ' is-static'}`}
                  transform={`translate(${spot.x} ${spot.y})`}
                  tabIndex={interactive ? (spot.number === focusNumber ? 0 : -1) : undefined}
                  role={interactive ? 'button' : undefined}
                  aria-label={interactive ? `第 ${spot.number} 章 ${spot.label}` : undefined}
                  aria-pressed={interactive ? active : undefined}
                  onClick={interactive ? () => onSelect?.(spot.number) : undefined}
                  onKeyDown={
                    interactive
                      ? (event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            onSelect?.(spot.number);
                            return;
                          }
                          const delta =
                            event.key === 'ArrowRight' || event.key === 'ArrowDown'
                              ? 1
                              : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                                ? -1
                                : 0;
                          if (!delta) return;
                          event.preventDefault();
                          const index = activeSpots.findIndex((item) => item.number === spot.number);
                          const next = activeSpots[(index + delta + activeSpots.length) % activeSpots.length];
                          if (!next) return;
                          onSelect?.(next.number);
                          window.requestAnimationFrame(() => {
                            svgRef.current?.querySelector<SVGGElement>(`[data-spot="${next.number}"]`)?.focus();
                          });
                        }
                      : undefined
                  }
                  onMouseEnter={() => onHover?.(spot.number)}
                  onFocus={() => onHover?.(spot.number)}
                >
                  <title>{`第 ${spot.number} 章 ${spot.label}`}</title>
                  {interactive && <circle r={compact ? '15' : '17'} className="pitch-spot-hit" />}
                  <circle r={compact ? '10.5' : '12.5'} className="pitch-spot-bg" />
                  <text className="pitch-spot-text" textAnchor="middle" dominantBaseline="central">
                    {spot.number}
                  </text>
                </g>
              );
            })}
          </g>
        )}
      </svg>
    </div>
  );
}

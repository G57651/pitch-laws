import type { LawMode } from '@/lib/types';

export interface LawSpot {
  number: number;
  slug: string;
  label: string;
  x: number;
  y: number;
}

/** 球场示意图上的 17 个规则热点（坐标基于 680×440 的 viewBox） */
export const LAW_SPOTS: Record<LawMode, LawSpot[]> = {
  '11': [
    { number: 1, slug: 'the-field-of-play', label: '比赛场地', x: 340, y: 112 },
    { number: 2, slug: 'the-ball', label: '球', x: 462, y: 168 },
    { number: 3, slug: 'the-players', label: '队员', x: 226, y: 166 },
    { number: 4, slug: 'the-players-equipment', label: '队员装备', x: 204, y: 270 },
    { number: 5, slug: 'the-referee', label: '裁判员', x: 312, y: 330 },
    { number: 6, slug: 'the-other-match-officials', label: '其他比赛官员', x: 552, y: 332 },
    { number: 7, slug: 'the-duration-of-the-match', label: '比赛时间', x: 130, y: 106 },
    { number: 8, slug: 'the-start-and-restart-of-play', label: '比赛开始与恢复', x: 340, y: 222 },
    { number: 9, slug: 'the-ball-in-and-out-of-play', label: '比赛进行与停止', x: 556, y: 114 },
    { number: 10, slug: 'determining-the-outcome-of-a-match', label: '确定比赛结果', x: 150, y: 344 },
    { number: 11, slug: 'offside', label: '越位', x: 502, y: 262 },
    { number: 12, slug: 'fouls-and-misconduct', label: '犯规与不正当行为', x: 404, y: 296 },
    { number: 13, slug: 'free-kicks', label: '任意球', x: 456, y: 342 },
    { number: 14, slug: 'the-penalty-kick', label: '罚球点球', x: 566, y: 212 },
    { number: 15, slug: 'the-throw-in', label: '掷界外球', x: 194, y: 98 },
    { number: 16, slug: 'the-goal-kick', label: '球门球', x: 112, y: 220 },
    { number: 17, slug: 'the-corner-kick', label: '角球', x: 92, y: 92 },
  ],
  futsal: [
    { number: 1, slug: 'the-pitch', label: '比赛场地', x: 340, y: 120 },
    { number: 2, slug: 'the-ball', label: '球', x: 434, y: 150 },
    { number: 3, slug: 'the-players', label: '队员', x: 246, y: 148 },
    { number: 4, slug: 'the-players-equipment', label: '队员装备', x: 196, y: 306 },
    { number: 5, slug: 'the-referees', label: '裁判员', x: 344, y: 310 },
    { number: 6, slug: 'the-other-match-officials', label: '其他比赛官员', x: 544, y: 322 },
    { number: 7, slug: 'the-duration-of-the-match', label: '比赛时间', x: 126, y: 116 },
    { number: 8, slug: 'the-start-and-restart-of-play', label: '比赛开始与恢复', x: 340, y: 222 },
    { number: 9, slug: 'the-ball-in-and-out-of-play', label: '比赛进行与停止', x: 554, y: 128 },
    { number: 10, slug: 'determining-the-outcome-of-a-match', label: '确定比赛结果', x: 132, y: 344 },
    { number: 11, slug: 'offside', label: '越位（五人制无越位）', x: 490, y: 280 },
    { number: 12, slug: 'fouls-and-misconduct', label: '犯规与不正当行为', x: 410, y: 282 },
    { number: 13, slug: 'free-kicks', label: '任意球', x: 452, y: 338 },
    { number: 14, slug: 'the-penalty-kick', label: '罚球点球', x: 154, y: 244 },
    { number: 15, slug: 'the-kick-in', label: '踢界外球', x: 206, y: 100 },
    { number: 16, slug: 'the-goal-clearance', label: '球门球', x: 566, y: 230 },
    { number: 17, slug: 'the-corner-kick', label: '角球', x: 98, y: 96 },
  ],
};

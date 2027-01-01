export const SITE_KEYWORDS = [
  '执哨',
  '执哨 WHISTLE',
  '执哨 足球竞赛规则',
  '足球竞赛规则',
  '足球规则',
  '2026/27 足球竞赛规则',
  '足球竞赛规则 2026/27',
  '十一人制足球竞赛规则',
  '五人制足球竞赛规则',
  '越位规则',
  '手球规则',
  '任意球规则',
  '罚球点球规则',
  '角球规则',
  '界外球规则',
  '足球裁判规则',
] as const;

export const DEFAULT_SITE_KEYWORDS = SITE_KEYWORDS.join(',');

export const INDEXNOW_KEY = '7f3a9c2e4b6d48a1b5c9e2f7a3d6c8e1';

export function buildWebsiteStructuredData(siteUrl: string) {
  const url = new URL('/', siteUrl).toString();
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: '执哨 WHISTLE',
    alternateName: ['执哨', '足球竞赛规则', '足球规则学习站'],
    url,
    description:
      '执哨 WHISTLE 是面向足球学习者与裁判爱好者的足球竞赛规则知识平台，提供 2026/27 十一人制与五人制足球竞赛规则、越位、手球、任意球、罚球点球等条款查询与学习笔记。',
    inLanguage: 'zh-CN',
  };
}

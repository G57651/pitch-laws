export interface HeaderNavItem {
  key: string;
  label: string;
  href: string;
  active: boolean;
  futsal?: boolean;
}

export function getHeaderNav(pathname: string): HeaderNavItem[] {
  const path = pathname.replace(/\/+$/, '') || '/';
  const isFutsalFigures = path === '/figures/futsal';
  const isElevenFigures = path === '/figures/11';
  const isFigures = path === '/figures' || path.startsWith('/figures/');
  const isFutsalRules =
    path === '/laws/futsal' ||
    path.startsWith('/laws/futsal/') ||
    path === '/chapters/futsal' ||
    path.startsWith('/chapters/futsal/');
  const isElevenRules =
    path === '/laws/11' ||
    path.startsWith('/laws/11/') ||
    path === '/chapters/11' ||
    path.startsWith('/chapters/11/');
  const isFutsal = isFutsalFigures || isFutsalRules;

  return [
    { key: 'home', label: '首页', href: '/', active: path === '/' || path === '/index.html' },
    {
      key: 'tactics',
      label: '3D演示',
      href: '/tactics',
      active: path === '/tactics' || path.startsWith('/tactics/'),
    },
    {
      key: '11',
      label: '十一人制',
      href: '/laws/11/',
      active: isElevenRules || isElevenFigures,
    },
    {
      key: 'futsal',
      label: '五人制',
      href: '/laws/futsal/',
      active: isFutsal,
      futsal: true,
    },
    {
      key: 'figures',
      label: '原书图示',
      href: isFutsal ? '/figures/futsal' : '/figures/11',
      active: isFigures,
    },
    {
      key: 'discussions',
      label: '讨论区',
      href: '/discussions',
      active: path === '/discussions' || path.startsWith('/discussions/'),
    },
    {
      key: 'notes',
      label: '学习笔记',
      href: '/notes',
      active: path === '/notes' || path.startsWith('/notes/'),
    },
    {
      key: 'compare',
      label: '条款对比',
      href: '/compare',
      active: path === '/compare' || path.startsWith('/compare/'),
    },
  ];
}

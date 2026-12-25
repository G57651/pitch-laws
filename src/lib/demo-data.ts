import type { Comment, Note, Post, Report, TargetType, Thread } from './types';

export interface DemoUser {
  id: string;
  email: string;
  passwordHash: string;
  displayName: string;
  role: 'member' | 'admin';
  bio: string;
  avatarSeed: string;
  createdAt: string;
}

export interface DemoReaction {
  id: string;
  userId: string;
  targetType: TargetType;
  targetId: string;
  kind: 'like';
  createdAt: string;
}

export type StoredNote = Omit<Note, 'authorName'>;
export type StoredThread = Omit<Thread, 'authorName' | 'authorRole' | 'likedByMe'>;
export type StoredComment = Omit<Comment, 'authorName' | 'authorRole' | 'likedByMe'>;
export type StoredReport = Omit<
  Report,
  'targetTitle' | 'targetExcerpt' | 'targetAuthor' | 'targetStatus' | 'targetThreadId' | 'reporterName'
>;

export type StoredPost = Omit<Post, 'authorName' | 'authorRole'>;

export interface DemoDB {
  version: 1;
  users: DemoUser[];
  notes: StoredNote[];
  threads: StoredThread[];
  comments: StoredComment[];
  reactions: DemoReaction[];
  reports: StoredReport[];
  posts?: StoredPost[];
  chapterOverrides?: Record<string, { body: string; updatedAt: string }>;
  sessionUserId: string | null;
}

export const DEMO_PASSWORD = 'demo1234';

export const DEMO_ACCOUNTS = [
  {
    id: 'u-admin',
    email: 'admin@pitchlaws.local',
    displayName: '规则编辑部',
    role: 'admin' as const,
    label: '管理员',
    hint: '可处理举报、隐藏内容，查看私有笔记',
  },
  {
    id: 'u-ref',
    email: 'ref@pitchlaws.local',
    displayName: '裁判员·老周',
    role: 'member' as const,
    label: '成员',
    hint: '越位、手球与纪律处罚讨论',
  },
  {
    id: 'u-coach',
    email: 'coach@pitchlaws.local',
    displayName: '五人制教练·阿哲',
    role: 'member' as const,
    label: '成员',
    hint: '五人制累计犯规与 4 秒发球',
  },
];

export async function hashPassword(email: string, password: string): Promise<string> {
  const input = new TextEncoder().encode(`pitchlaws::${email.trim().toLowerCase()}::${password}`);
  if (typeof globalThis.crypto?.subtle !== 'undefined') {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let hash = 2166136261;
  for (const byte of input) {
    hash ^= byte;
    hash = Math.imul(hash, 16777619);
  }
  return `fnv-${(hash >>> 0).toString(16)}`;
}

function ago(minutes: number, now: number): string {
  return new Date(now - minutes * 60 * 1000).toISOString();
}

const DAY = 24 * 60;

export async function createSeed(now = Date.now()): Promise<DemoDB> {
  const passwordHash = await hashPassword('admin@pitchlaws.local', DEMO_PASSWORD);
  const users: DemoUser[] = [
    {
      id: 'u-admin',
      email: 'admin@pitchlaws.local',
      passwordHash,
      displayName: '规则编辑部',
      role: 'admin',
      bio: '整理 2026/27 竞赛规则要点，欢迎纠错与讨论。',
      avatarSeed: 'editor',
      createdAt: ago(60 * DAY, now),
    },
    {
      id: 'u-ref',
      email: 'ref@pitchlaws.local',
      passwordHash: await hashPassword('ref@pitchlaws.local', DEMO_PASSWORD),
      displayName: '裁判员·老周',
      role: 'member',
      bio: '基层十一人制裁判，关注越位、手球与纪律处罚尺度。',
      avatarSeed: 'referee',
      createdAt: ago(40 * DAY, now),
    },
    {
      id: 'u-coach',
      email: 'coach@pitchlaws.local',
      passwordHash: await hashPassword('coach@pitchlaws.local', DEMO_PASSWORD),
      displayName: '五人制教练·阿哲',
      role: 'member',
      bio: '青训五人制教练，研究累计犯规与定位球战术。',
      avatarSeed: 'coach',
      createdAt: ago(32 * DAY, now),
    },
    {
      id: 'u-flank',
      email: 'flank@pitchlaws.local',
      passwordHash: await hashPassword('flank@pitchlaws.local', DEMO_PASSWORD),
      displayName: '边路小将',
      role: 'member',
      bio: '野球场边锋，正在系统补规则。',
      avatarSeed: 'winger',
      createdAt: ago(12 * DAY, now),
    },
    {
      id: 'u-guest',
      email: 'guest@pitchlaws.local',
      passwordHash: await hashPassword('guest@pitchlaws.local', DEMO_PASSWORD),
      displayName: '路过球迷',
      role: 'member',
      bio: '',
      avatarSeed: 'guest',
      createdAt: ago(5 * DAY, now),
    },
  ];

  const notes: StoredNote[] = [
    {
      id: 'note-offside-three-steps',
      userId: 'u-ref',
      title: '越位判罚三步法：位置 → 触球 → 参与比赛',
      body: `## 判罚三步法

越位判断可以拆成三步，缺一不可：

1. **位置**：同队队员传球或触球瞬间，头、躯干或脚是否在对方半场，且比球和倒数第二名对方队员更靠近球门线；
2. **触球**：是否确实由同队队员传出或触到；
3. **参与**：是否干扰比赛、干扰对手，或从反弹球、变线球中获得利益。

## 容易漏掉的例外

- 掷界外球、角球、球门球不能直接形成越位犯规；
- 对方队员**故意**触球后的球，一般不判越位；
- 手臂和手不计入越位位置判断，守门员的手臂也一样；
- 与倒数第二名对方队员齐平，不处于越位位置。

> 自己的口诀：**先看线、再看参与、最后看来源**。来源是界外球、角球或球门球，直接排除越位。

## 复习时要能脱口而出的数字

- 越位犯规判给对方 **间接任意球**，在犯规地点主罚；
- 如果在对方球门区内犯规，间接任意球放在球门区线上、距犯规地点最近且平行于球门线的位置。`,
      visibility: 'public',
      tags: ['越位', '判罚', '学习法'],
      lawMode: '11',
      chapterSlug: 'offside',
      sectionId: 'offside-offence',
      createdAt: ago(3 * DAY, now),
      updatedAt: ago(2 * DAY, now),
    },
    {
      id: 'note-futsal-accumulated',
      userId: 'u-coach',
      title: '五人制累计犯规：第 5 次和第 6 次到底差在哪？',
      body: `## 先记住两个数字

- **第 5 次累计犯规**：普通直接任意球，防守方**可以排人墙**；计时员会发出明显信号提醒双方。
- **第 6 次及以后**：无墙直接任意球（DFKSAF），球放在 10 米第二罚球点；如果犯规地点比 10 米点更靠近球门且位于罚球区外，主罚方可以选择在犯规地点主罚。

## 哪些犯规计入累计？

- 被判罚**直接任意球**的犯规计 1 次；
- 被判罚**间接任意球**的犯规不计；
- 在罚球区内犯规被判罚**点球**的不计；
- 按球队、按半场分别计算，半场结束清零。

## 第 6 次无墙任意球的限制

1. 守门员须距球至少 **5 米**；
2. 除主罚队员和守门员外，其他队员须在球后方至少 5 米，并位于罚球区外；
3. 主罚队员须在裁判员鸣哨后 **4 秒内直接射门**，不能传球，也不能在完成助跑后再做假动作；
4. 如果没直接射门或超时，改判对方间接任意球。

## 2026/27 的新变化

替补席上的教练、替补或球队官员因异议或侮辱性言行被出牌，**计入球队累计犯规**；但若因此达到第 6 次，不立即判 10 米任意球，而是等该队下一次场上直接任意球犯规时再触发。

> 战术提醒：领先一球且累计犯规到 5 次时，中场附近的无谓拉拽代价极大，防守脚步要先到位。`,
      visibility: 'public',
      tags: ['五人制', '累计犯规', '任意球'],
      lawMode: 'futsal',
      chapterSlug: 'free-kicks',
      sectionId: 'futsal-accumulated-fouls',
      createdAt: ago(4 * DAY, now),
      updatedAt: ago(1 * DAY, now),
    },
    {
      id: 'note-substitution-2026',
      userId: 'u-admin',
      title: '2026/27 换人新规速记：10 秒离场 + 1 分钟等待',
      body: `## 10 秒离场

被换下队员须在换人牌显示或裁判员示意后 **10 秒内** 离场（安全、伤情等客观原因除外）。超时后该队员仍须离场，但替补队员要等到比赛恢复满 **1 分钟后的首次死球** 才能进场。

## 因伤离场

因伤导致比赛停止，或非门将球员在场内接受评估或治疗，通常须在比赛恢复后离场满 1 分钟才能回场；如果被替换，替补可以立即进场。

规则列明的例外包括：

- 守门员受伤；
- 严重头部伤；
- 与队友相撞；
- 对方犯规导致该队员被警告或罚令出场；
- 其他规则列明的情形。

## 记忆卡片

> **10 秒不离场 → 替补等 1 分钟；伤员场内治疗 → 恢复后等 1 分钟。**`,
      visibility: 'public',
      tags: ['2026/27 新规', '换人', '伤病'],
      lawMode: '11',
      chapterSlug: 'the-players',
      sectionId: 'substitution',
      createdAt: ago(2 * DAY, now),
      updatedAt: ago(20 * 60, now),
    },
    {
      id: 'note-futsal-restarts',
      userId: 'u-coach',
      title: '4 秒发球：哪些恢复比赛受限制？',
      body: `## 受 4 秒限制的恢复比赛

- 踢界外球；
- 角球；
- 任意球（裁判鸣哨后）；
- 球门球（守门员发球）；
- 守门员在本方半场控球（用手或脚控制球）。

## 不受 4 秒限制的恢复比赛

- **开球**（上下半场开球、进球后开球）；
- **罚球点球**；
- 坠球。

超时判罚举例：踢界外球、角球、球门球超 4 秒，改判对方同类恢复比赛（角球 → 对方球门球，球门球 → 对方角球）；任意球超 4 秒改判对方间接任意球。

> 训练时可以让孩子听哨后大声数“1、2、3、4”，把规则练成节奏感。`,
      visibility: 'public',
      tags: ['五人制', '4 秒', '恢复比赛'],
      lawMode: 'futsal',
      chapterSlug: 'free-kicks',
      sectionId: 'futsal-free-kick-types',
      createdAt: ago(5 * DAY, now),
      updatedAt: ago(5 * DAY, now),
    },
    {
      id: 'note-editor-draft',
      userId: 'u-admin',
      title: '编辑部草稿：待核对条目（私有）',
      body: `这是一条仅自己可见的私有笔记，用来验证“私密 / 公开”权限。

## 待核对

- [ ] 十一人制第 12 章守门员手球表述再核对一遍；
- [ ] 越位“故意触球”的示例补充；
- [ ] 五人制视频支持挑战失败次数的表述；
- [ ] 等用户提供授权全文后，把状态从 \`summary\` 替换为正式文本。

> 私有笔记不会出现在公开笔记广场，也不会被其他用户看到。`,
      visibility: 'private',
      tags: ['草稿', '编辑部'],
      lawMode: null,
      chapterSlug: null,
      sectionId: null,
      createdAt: ago(9 * 60, now),
      updatedAt: ago(4 * 60, now),
    },
  ];

  const threadsRaw: Array<Omit<StoredThread, 'replyCount' | 'likeCount' | 'lastActivityAt'>> = [
    {
      id: 'thread-handball',
      userId: 'u-flank',
      title: '手球里「手臂使身体不自然地扩大」到底怎么判断？',
      body: `上周野球碰到两个球，想请教大家：

1. 防守队员背对来球、手臂自然下垂但没贴紧身体，球打在小臂上；
2. 禁区里队员侧身封堵，手臂张开超过肩宽，球打在肘部附近。

我的理解是：第一个不算手球，第二个应该算。但“不自然地扩大身体体积”这句话到底有没有更清晰的标准？裁判视角主要看什么？`,
      lawMode: '11',
      chapterSlug: 'fouls-and-misconduct',
      tags: ['手球', '判罚'],
      status: 'visible',
      createdAt: ago(26 * 60, now),
    },
    {
      id: 'thread-accumulated',
      userId: 'u-coach',
      title: '五人制第 6 次累计犯规：防守方到底能不能提前移动？',
      body: `带队打比赛时遇到第 6 次累计犯规的无墙任意球，防守方一直问能不能在人墙线后提前横移。

我的理解是：除守门员外，其他人必须站在球后方至少 5 米、罚球区外，而且不能在球踢出前进入 5 米范围。想确认一下：如果防守方提前进了 5 米但没挡住射门，进球算不算？`,
      lawMode: 'futsal',
      chapterSlug: 'free-kicks',
      tags: ['五人制', '累计犯规', '任意球'],
      status: 'visible',
      createdAt: ago(50 * 60, now),
    },
    {
      id: 'thread-sub-10s',
      userId: 'u-admin',
      title: '2026/27 新规讨论：换人 10 秒离场超时后，替补要等多久？',
      body: `2026/27 规则对换人增加了时间约束：被换下队员须在换人牌显示或裁判员示意后 10 秒内离场。

超时之后，规则并不是取消换人，而是：该队员仍须离场，替补队员要等到比赛恢复满 1 分钟后的首次死球才能进场。

有两个细节想听听一线裁判和教练的看法：

- 第四官员举牌后，10 秒从什么时候开始算？
- 如果这时刚好有伤停或换人机会已经用完，怎么和竞赛规程衔接？`,
      lawMode: '11',
      chapterSlug: 'the-players',
      tags: ['2026/27 新规', '换人'],
      status: 'visible',
      createdAt: ago(72 * 60, now),
    },
    {
      id: 'thread-intro',
      userId: 'u-flank',
      title: '新人报到：大家平时怎么整理规则笔记？',
      body: `刚开始系统看规则，发现光读条文很容易忘。想问问大家平时怎么记笔记：

- 按赛制分开记，还是按主题（越位、手球、恢复比赛）记？
- 会自己画球场示意图吗？
- 规则更新之后旧笔记怎么处理？

欢迎分享你的方法，也欢迎直接来本站的「学习笔记」里建一条试试。`,
      lawMode: null,
      chapterSlug: null,
      tags: ['交流', '学习方法'],
      status: 'visible',
      createdAt: ago(90 * 60, now),
    },
    {
      id: 'thread-futsal-penalty',
      userId: 'u-ref',
      title: '五人制 6 米点球与十一人制 11 米点球：门将提前移动的判罚尺度一样吗？',
      body: `最近在补五人制规则，发现罚球点球在 6 米罚球点执行，程序上和十一人制有不少相似之处，但细节不同。

想讨论的是：如果守门员在球被踢出前双脚都离开了球门线，而球没有进，五人制是重罚还是判间接任意球？有没有和十一人制不一致的地方？`,
      lawMode: 'futsal',
      chapterSlug: 'the-penalty-kick',
      tags: ['五人制', '罚球点球', '守门员'],
      status: 'visible',
      createdAt: ago(30 * 60, now),
    },
  ];

  const commentsRaw: Array<Omit<StoredComment, 'likeCount' | 'status'>> = [
    {
      id: 'comment-handball-1',
      threadId: 'thread-handball',
      userId: 'u-ref',
      body: `先看三个维度：手臂位置、手臂与身体的距离、以及这个动作是否让身体承担了本不该承担的风险。

你举的第一个球，如果手臂确实贴近躯干且没有主动扩大防守面积，通常不判；第二个球手臂明显超过肩宽，风险由防守方自己制造，判手球更稳妥。`,
      createdAt: ago(22 * 60, now),
    },
    {
      id: 'comment-handball-2',
      threadId: 'thread-handball',
      userId: 'u-coach',
      body: '补充一句：近距离、来不及反应的球即使打到手臂，裁判也会考虑距离和反应时间；但球从自己脚上弹到手臂上，通常不判。',
      createdAt: ago(8 * 60, now),
    },
    {
      id: 'comment-handball-3',
      threadId: 'thread-handball',
      userId: 'u-flank',
      body: '明白了，关键还是看风险承担和手臂有没有让身体体积不自然扩大。感谢两位！',
      createdAt: ago(5 * 60, now),
    },
    {
      id: 'comment-acc-1',
      threadId: 'thread-accumulated',
      userId: 'u-ref',
      body: '第 6 次无墙任意球，除守门员外其他防守队员要在球后方至少 5 米，并且位于罚球区外；守门员至少距球 5 米。提前移动属于违规，视是否影响射门决定重罚或警告。',
      createdAt: ago(40 * 60, now),
    },
    {
      id: 'comment-acc-2',
      threadId: 'thread-accumulated',
      userId: 'u-admin',
      body: '补充：主罚队员必须在裁判鸣哨后 4 秒内直接射门，不能传球，也不能完成助跑后再做假动作。',
      createdAt: ago(20 * 60, now),
    },
    {
      id: 'comment-sub-1',
      threadId: 'thread-sub-10s',
      userId: 'u-ref',
      body: '按 2026/27 的表述，超时后替补要等到比赛恢复且满 1 分钟后的第一次死球；第四官员递交换人牌或裁判员示意时开始计时比较清晰。',
      createdAt: ago(60 * 60, now),
    },
    {
      id: 'comment-sub-2',
      threadId: 'thread-sub-10s',
      userId: 'u-coach',
      body: '实际执法里裁判会给明确信号，第四官员举牌时也会提示。教练组最好提前让替补站到技术区域附近，别等到死球才叫人。',
      createdAt: ago(25 * 60, now),
    },
    {
      id: 'comment-intro-1',
      threadId: 'thread-intro',
      userId: 'u-coach',
      body: '我是按「赛制 + 章节」记：先用自己的话写一条结论，再贴关键数字，最后留一句口诀。比如五人制累计犯规就是「5 次有墙、6 次无墙、4 秒射门」。',
      createdAt: ago(80 * 60, now),
    },
    {
      id: 'comment-intro-2',
      threadId: 'thread-intro',
      userId: 'u-admin',
      body: '网站里的「学习笔记」可以按章节关联，还能选择公开或仅自己可见。建议每看完一章就写 3 条要点，效果很好。',
      createdAt: ago(70 * 60, now),
    },
    {
      id: 'comment-pen-1',
      threadId: 'thread-futsal-penalty',
      userId: 'u-ref',
      body: '五人制点球在 6 米罚球点执行，主罚队员须直接射门。守门员至少要有一只脚站在球门线上。若守门员提前移动且球没有进，通常应重罚；初犯可先警告。',
      createdAt: ago(28 * 60, now),
    },
    {
      id: 'comment-pen-2',
      threadId: 'thread-futsal-penalty',
      userId: 'u-guest',
      body: '别争了，你们都不懂球，裁判怎么吹就怎么听，输了就是菜。',
      createdAt: ago(18 * 60, now),
    },
  ];

  const comments: StoredComment[] = commentsRaw.map((c) => ({
    ...c,
    status: 'visible',
    likeCount: 0,
  }));

  const reactionSpec: Array<[string, TargetType, string]> = [
    ['u-coach', 'thread', 'thread-handball'],
    ['u-ref', 'thread', 'thread-handball'],
    ['u-admin', 'thread', 'thread-handball'],
    ['u-ref', 'thread', 'thread-accumulated'],
    ['u-admin', 'thread', 'thread-accumulated'],
    ['u-coach', 'thread', 'thread-sub-10s'],
    ['u-ref', 'thread', 'thread-sub-10s'],
    ['u-flank', 'thread', 'thread-sub-10s'],
    ['u-admin', 'thread', 'thread-sub-10s'],
    ['u-coach', 'thread', 'thread-intro'],
    ['u-admin', 'thread', 'thread-intro'],
    ['u-coach', 'thread', 'thread-futsal-penalty'],
    ['u-flank', 'comment', 'comment-handball-1'],
    ['u-coach', 'comment', 'comment-handball-1'],
    ['u-coach', 'comment', 'comment-sub-1'],
    ['u-admin', 'comment', 'comment-pen-1'],
    ['u-coach', 'comment', 'comment-pen-1'],
  ];

  const reactions: DemoReaction[] = reactionSpec.map(([userId, targetType, targetId], index) => ({
    id: `reaction-seed-${index + 1}`,
    userId,
    targetType,
    targetId,
    kind: 'like',
    createdAt: ago(60 + index * 7, now),
  }));

  const likeCount = (targetType: TargetType, targetId: string) =>
    reactions.filter((r) => r.targetType === targetType && r.targetId === targetId).length;
  const replyCount = (threadId: string) =>
    comments.filter((c) => c.threadId === threadId && c.status === 'visible').length;

  const lastActivity: Record<string, number> = {
    'thread-handball': 5 * 60,
    'thread-accumulated': 20 * 60,
    'thread-sub-10s': 25 * 60,
    'thread-intro': 70 * 60,
    'thread-futsal-penalty': 18 * 60,
  };

  const threads: StoredThread[] = threadsRaw.map((t) => ({
    ...t,
    replyCount: replyCount(t.id),
    likeCount: likeCount('thread', t.id),
    lastActivityAt: ago(lastActivity[t.id] ?? 60, now),
  }));

  const commentsFinal: StoredComment[] = comments.map((c) => ({
    ...c,
    likeCount: likeCount('comment', c.id),
  }));

  const reports: StoredReport[] = [
    {
      id: 'report-seed-1',
      targetType: 'comment',
      targetId: 'comment-pen-2',
      reporterId: 'u-coach',
      reason: '不友善或攻击性言论',
      detail: '对事不对人，这条回复涉嫌人身攻击并否定讨论本身，请管理员处理。',
      status: 'open',
      createdAt: ago(17 * 60, now),
      resolvedAt: null,
    },
  ];

  const posts: StoredPost[] = [
    {
      id: 'post-welcome',
      authorId: 'u-admin',
      title: '为什么我们决定把规则书做成一个可讨论的网站',
      summary: '规则不该只躺在 PDF 里。我们希望每一章都能被检索、被做笔记、被讨论，也能被写成一篇文章。',
      body: [
        '## 从一个具体的问题开始',
        '',
        '看球的时候，最容易吵起来的从来不是比分，而是「这球到底犯不犯规」。越位、手球、DOGSO，每一条规则背后都有具体的场景。',
        '',
        '我们把 2026/27 的十一人制与五人制规则整理成了 34 章，每一章都对应到球场上的位置，也保留了原书插图。',
        '',
        '## 这个站点能做什么',
        '',
        '- 按章节查规则原文，配合原书插图理解判罚',
        '- 把理解写成自己的学习笔记，公开或私有',
        '- 在讨论区围绕具体条款交流，遇到问题可以举报',
        '- 在博客里读更完整的专题文章',
        '',
        '> 本站为独立学习工具，正式执裁请以 IFAB / FIFA 官方最新文本为准。',
        '',
        '如果你也想写点什么，欢迎在讨论区留言。',
      ].join('\n'),
      coverImage: '/book/11-p024.webp',
      tags: ['站点说明', '规则学习'],
      status: 'published',
      pinned: true,
      publishedAt: ago(3 * DAY, now),
      createdAt: ago(3 * DAY, now),
      updatedAt: ago(3 * DAY, now),
    },
    {
      id: 'post-handball',
      authorId: 'u-admin',
      title: '手球到底怎么判：从「腋窝线」说起',
      summary: '2026/27 的手球条款把手臂上端边界定义为腋窝底部。理解这一点，才能判断「身体是否不自然扩大」。',
      body: [
        '## 判断顺序',
        '',
        '先看手臂位置是否让身体**不自然地扩大**，再看球是否来自自己或队友的身体反弹。',
        '',
        '1. 手臂是否处于自然动作形成的合理位置',
        '2. 球是否直接进入对方球门（即使是意外手球）',
        '3. 是否在进球或明显得分机会前手球',
        '',
        '原书第 12 章给出了图示，可以直接对照：[查看手球章节](/laws/11/fouls-and-misconduct/#fouls-handball)。',
      ].join('\n'),
      coverImage: '/book/11-p059.webp',
      tags: ['手球', '犯规'],
      status: 'published',
      pinned: false,
      publishedAt: ago(DAY, now),
      createdAt: ago(DAY, now),
      updatedAt: ago(DAY, now),
    },
    {
      id: 'post-futsal-4s',
      authorId: 'u-admin',
      title: '五人制的 4 秒：为什么它改变了比赛节奏',
      summary: '踢界外球、角球、任意球、球门球与门将控球都必须在 4 秒内发出，这让五人制几乎没有「拖延」的空间。',
      body: [
        '## 4 秒适用于哪些恢复比赛',
        '',
        '- 踢界外球',
        '- 角球',
        '- 直接与间接任意球（含 DFKSAF）',
        '- 球门球',
        '- 守门员在本方半场控球',
        '',
        '开球与罚球点球不计四秒。',
        '',
        '对照条款：[五人制第 13 章 任意球](/laws/futsal/free-kicks/)。',
      ].join('\n'),
      coverImage: '',
      tags: ['五人制', '4 秒'],
      status: 'draft',
      pinned: false,
      publishedAt: null,
      createdAt: ago(120, now),
      updatedAt: ago(60, now),
    },
  ];

  return {
    version: 1,
    users,
    notes,
    threads,
    comments: commentsFinal,
    reactions,
    reports,
    posts,
    sessionUserId: null,
  };
}

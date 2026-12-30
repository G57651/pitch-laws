export type LawMode = '11' | 'futsal';
export type Role = 'member' | 'admin';
export type Visibility = 'private' | 'public';
export type ContentStatus = 'visible' | 'hidden';
export type TargetType = 'thread' | 'comment';
export type ReportStatus = 'open' | 'resolved' | 'dismissed';

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  displayName: string;
  role: Role;
  bio: string;
  avatarSeed: string;
  createdAt: string;
}

export interface ProfileSummary {
  id: string;
  displayName: string;
  role: Role;
  bio: string;
  avatarSeed: string;
  createdAt: string;
}

export interface Note {
  id: string;
  userId: string;
  authorName: string;
  authorUsername?: string;
  authorAvatarSeed?: string;
  title: string;
  body: string;
  visibility: Visibility;
  tags: string[];
  lawMode: LawMode | null;
  chapterSlug: string | null;
  sectionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NoteInput {
  title: string;
  body: string;
  visibility: Visibility;
  tags: string[];
  lawMode: LawMode | null;
  chapterSlug: string | null;
  sectionId: string | null;
}

export interface Thread {
  id: string;
  userId: string;
  authorName: string;
  authorRole: Role;
  title: string;
  body: string;
  lawMode: LawMode | null;
  chapterSlug: string | null;
  tags: string[];
  status: ContentStatus;
  replyCount: number;
  likeCount: number;
  likedByMe: boolean;
  lastActivityAt: string;
  createdAt: string;
}

export interface ThreadInput {
  title: string;
  body: string;
  lawMode: LawMode | null;
  chapterSlug: string | null;
  tags: string[];
}

export type ThreadSort = 'active' | 'new' | 'replies';

export interface ThreadFilter {
  lawMode?: LawMode | null;
  chapterSlug?: string;
  tag?: string;
  userId?: string;
  sort?: ThreadSort;
  includeHidden?: boolean;
}

export interface Comment {
  id: string;
  threadId: string;
  userId: string;
  authorName: string;
  authorRole: Role;
  body: string;
  status: ContentStatus;
  likeCount: number;
  likedByMe: boolean;
  createdAt: string;
}

export interface Report {
  id: string;
  targetType: TargetType;
  targetId: string;
  targetTitle: string;
  targetExcerpt: string;
  targetAuthor: string;
  targetStatus: 'visible' | 'hidden' | 'deleted';
  targetThreadId: string | null;
  reporterId: string;
  reporterName: string;
  reason: string;
  detail: string;
  status: ReportStatus;
  createdAt: string;
  resolvedAt: string | null;
}

export interface AdminOverview {
  reports: Report[];
  hiddenThreads: Thread[];
  hiddenComments: (Comment & { threadTitle: string })[];
  editedChapters?: number;
}

export type PostStatus = 'draft' | 'published';

export interface Post {
  id: string;
  authorId: string;
  authorName: string;
  authorRole: Role;
  title: string;
  summary: string;
  body: string;
  coverImage: string;
  tags: string[];
  status: PostStatus;
  pinned: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PostInput {
  title: string;
  summary: string;
  body: string;
  coverImage: string;
  tags: string[];
  status: PostStatus;
  pinned: boolean;
}

export interface ChapterOverride {
  mode: LawMode;
  slug: string;
  body: string;
  updatedAt: string;
}

export interface ChapterOverrideInput {
  mode: LawMode;
  slug: string;
  body: string;
}

export interface AdminUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  bio: string;
  avatarSeed: string;
  createdAt: string;
  lastLoginAt: string;
  notes: number;
  threads: number;
  comments: number;
  reportsFiled: number;
  posts: number;
}

export interface AdminSummary {
  users: number;
  admins: number;
  posts: number;
  publishedPosts: number;
  threads: number;
  hiddenThreads: number;
  comments: number;
  hiddenComments: number;
  openReports: number;
  inactiveUsers: number;
}

export interface AdminUserFilter {
  query?: string;
  role?: Role | 'all';
  inactive?: boolean;
}

export interface ProfileData {
  profile: ProfileSummary;
  stats: {
    publicNotes: number;
    threads: number;
    comments: number;
    likesReceived: number;
  };
  notes: Note[];
  threads: Thread[];
}

export interface ChapterMeta {
  slug: string;
  number: number;
  title: string;
  summary: string;
  tags: string[];
  readMinutes: number;
  newRulesCount: number;
  firstSectionId: string | null;
  sections: { id: string; title: string }[];
  bookPages?: number[];
}

export interface ModeChapters {
  mode: LawMode;
  label: string;
  english: string;
  tagline: string;
  chapters: ChapterMeta[];
}

export interface SearchEntry {
  mode: LawMode;
  chapterSlug: string;
  chapterNumber: number;
  chapterTitle: string;
  sectionId: string | null;
  sectionTitle: string | null;
  title: string;
  excerpt: string;
  tags: string[];
  href: string;
}

export interface LawTocItem {
  id: string;
  title: string;
}

export interface LawChapterFull {
  mode: LawMode;
  number: number;
  slug: string;
  title: string;
  summary: string;
  bookPages?: number[];
  keyPoints: string[];
  newRules: string[];
  compare: string;
  tags: string[];
  readMinutes: number;
  edition: string;
  updatedAt: string;
  status: string;
  officialUrl: string;
  toc: LawTocItem[];
  html: string;
  bodyMarkdown: string;
}

-- ============================================================================
-- 球场法则 Pitch Laws · Supabase 数据库结构与权限策略
-- 2026/27 规则学习站：profiles / notes / threads / comments / reactions / reports
--
-- 使用方式：
--   1. 新建 Supabase 项目，在 SQL Editor 中完整执行本文件（可重复执行）。
--   2. Authentication → Providers 开启 Email；按需关闭 “Confirm email”（本地测试可关闭，
--      正式上线建议开启并配置自定义 SMTP）。
--   3. Authentication → URL Configuration：Site URL 填你的站点地址；Redirect URLs 加入
--      https://你的域名/** 与本地 http://localhost:4321/**。
--   4. 将站点环境变量 PUBLIC_SUPABASE_URL、PUBLIC_SUPABASE_ANON_KEY 配置到 Cloudflare Pages。
--      切勿在任何前端代码或聊天中暴露 service_role key。
--   5. 注册第一个账号后，在 SQL Editor 执行文件末尾的“设置管理员”语句。
--
-- 安全模型：所有表启用 RLS。普通用户只能读写自己的数据、读取公开/可见内容；
-- 管理员通过 profiles.role = 'admin' 识别，可读取隐藏内容、处理举报。
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 通用函数
-- ----------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- profiles：用户资料（与 auth.users 一对一）
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '新球员' check (char_length(display_name) between 1 and 24),
  role text not null default 'member' check (role in ('member', 'admin')),
  bio text not null default '' check (char_length(bio) <= 200),
  avatar_seed text not null default '',
  created_at timestamptz not null default now()
);

-- 新用户注册时自动创建 profile（昵称取 raw_user_meta_data.display_name）
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, avatar_seed)
  values (
    new.id,
    left(
      coalesce(
        nullif(new.raw_user_meta_data ->> 'display_name', ''),
        split_part(coalesce(new.email, 'player'), '@', 1)
      ),
      24
    ),
    coalesce(new.email, new.id::text)
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 防止普通用户通过更新 profiles 自我提权或修改 id
create or replace function public.protect_profile_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'profile id cannot be changed';
  end if;
  if new.role is distinct from old.role then
    -- SQL Editor / service_role 场景 auth.uid() 为空，允许初始化管理员；
    -- 普通已登录用户只有在自身是管理员时才允许修改角色
    if auth.uid() is not null and not public.is_admin() then
      raise exception 'only admins can change roles';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_protect_role on public.profiles;
create trigger profiles_protect_role
  before update on public.profiles
  for each row execute function public.protect_profile_role();

-- ----------------------------------------------------------------------------
-- notes：学习笔记（私有 / 公开）
-- ----------------------------------------------------------------------------
create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  body text not null default '',
  visibility text not null default 'private' check (visibility in ('private', 'public')),
  tags text[] not null default '{}',
  law_mode text check (law_mode in ('11', 'futsal')),
  chapter_slug text,
  section_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (law_mode is not null or (chapter_slug is null and section_id is null)),
  check (chapter_slug is not null or section_id is null)
);

create index if not exists notes_public_idx on public.notes (visibility, updated_at desc);
create index if not exists notes_user_idx on public.notes (user_id, updated_at desc);

drop trigger if exists notes_touch_updated on public.notes;
create trigger notes_touch_updated
  before update on public.notes
  for each row execute function public.touch_updated_at();

create or replace function public.protect_note_owner()
returns trigger
language plpgsql
as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'note owner cannot be changed';
  end if;
  new.created_at = old.created_at;
  return new;
end;
$$;

drop trigger if exists notes_protect_owner on public.notes;
create trigger notes_protect_owner
  before update on public.notes
  for each row execute function public.protect_note_owner();

-- ----------------------------------------------------------------------------
-- threads：讨论帖
-- ----------------------------------------------------------------------------
create table if not exists public.threads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 2 and 120),
  body text not null check (char_length(body) between 1 and 10000),
  law_mode text check (law_mode in ('11', 'futsal')),
  chapter_slug text,
  tags text[] not null default '{}',
  status text not null default 'visible' check (status in ('visible', 'hidden')),
  reply_count integer not null default 0 check (reply_count >= 0),
  like_count integer not null default 0 check (like_count >= 0),
  last_activity_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists threads_activity_idx on public.threads (status, last_activity_at desc);
create index if not exists threads_chapter_idx on public.threads (law_mode, chapter_slug);
create index if not exists threads_user_idx on public.threads (user_id, created_at desc);

-- ----------------------------------------------------------------------------
-- comments：讨论回复
-- ----------------------------------------------------------------------------
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.threads(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 2000),
  status text not null default 'visible' check (status in ('visible', 'hidden')),
  like_count integer not null default 0 check (like_count >= 0),
  created_at timestamptz not null default now()
);

create index if not exists comments_thread_idx on public.comments (thread_id, created_at asc);
create index if not exists comments_user_idx on public.comments (user_id, created_at desc);

-- ----------------------------------------------------------------------------
-- reactions：点赞（帖子 / 回复）
-- ----------------------------------------------------------------------------
create table if not exists public.reactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  target_type text not null check (target_type in ('thread', 'comment')),
  target_id uuid not null,
  kind text not null default 'like' check (kind in ('like')),
  created_at timestamptz not null default now(),
  unique (user_id, target_type, target_id, kind)
);

create index if not exists reactions_target_idx on public.reactions (target_type, target_id);

-- ----------------------------------------------------------------------------
-- reports：举报记录
-- ----------------------------------------------------------------------------
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  target_type text not null check (target_type in ('thread', 'comment')),
  target_id uuid not null,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reason text not null check (char_length(reason) between 1 and 40),
  detail text not null default '' check (char_length(detail) <= 500),
  status text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (reporter_id, target_type, target_id)
);

create index if not exists reports_status_idx on public.reports (status, created_at desc);
-- ----------------------------------------------------------------------------
-- 博客文章：管理员在 /admin 撰写并管理，前台首页展示已发布文章
-- ----------------------------------------------------------------------------
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 2 and 140),
  summary text not null default '' check (char_length(summary) <= 300),
  body text not null check (char_length(body) between 1 and 40000),
  cover_image text not null default '',
  tags text not null default '[]',
  status text not null default 'draft' check (status in ('draft', 'published')),
  pinned boolean not null default false,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists posts_status_idx on public.posts (status, pinned desc, published_at desc);
create index if not exists posts_author_idx on public.posts (author_id, updated_at desc);

-- 规则章节内容覆盖：管理员编辑章节正文后生效，删除覆盖恢复原内容
create table if not exists public.chapters (
  mode text not null check (mode in ('11', 'futsal')),
  slug text not null,
  body text not null check (char_length(body) >= 1),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (mode, slug)
);

drop policy if exists posts_select_published on public.posts;
create policy posts_select_published on public.posts
  for select using (status = 'published' or public.is_admin());

drop policy if exists posts_admin_write on public.posts;
create policy posts_admin_write on public.posts
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists chapters_select_admin on public.chapters;
create policy chapters_select_admin on public.chapters
  for select using (public.is_admin());

drop policy if exists chapters_admin_write on public.chapters;
create policy chapters_admin_write on public.chapters
  for all using (public.is_admin()) with check (public.is_admin());


-- ----------------------------------------------------------------------------
-- 计数同步触发器（definer 执行，不受 RLS 限制）
-- ----------------------------------------------------------------------------
create or replace function public.sync_comment_counts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    update public.threads
       set reply_count = (
             select count(*) from public.comments c
             where c.thread_id = new.thread_id and c.status = 'visible'
           ),
           last_activity_at = now()
     where id = new.thread_id;
    return new;
  elsif tg_op = 'DELETE' then
    update public.threads
       set reply_count = (
             select count(*) from public.comments c
             where c.thread_id = old.thread_id and c.status = 'visible'
           )
     where id = old.thread_id;
    return old;
  else
    update public.threads
       set reply_count = (
             select count(*) from public.comments c
             where c.thread_id = new.thread_id and c.status = 'visible'
           )
     where id = new.thread_id;
    return new;
  end if;
end;
$$;

drop trigger if exists comments_sync_counts on public.comments;
create trigger comments_sync_counts
  after insert or update of status or delete on public.comments
  for each row execute function public.sync_comment_counts();

create or replace function public.sync_reaction_counts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  t_type text;
  t_id uuid;
begin
  if tg_op = 'INSERT' then
    t_type := new.target_type;
    t_id := new.target_id;
  else
    t_type := old.target_type;
    t_id := old.target_id;
  end if;

  if t_type = 'thread' then
    update public.threads
       set like_count = (
             select count(*) from public.reactions r
             where r.target_type = 'thread' and r.target_id = t_id and r.kind = 'like'
           )
     where id = t_id;
  elsif t_type = 'comment' then
    update public.comments
       set like_count = (
             select count(*) from public.reactions r
             where r.target_type = 'comment' and r.target_id = t_id and r.kind = 'like'
           )
     where id = t_id;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists reactions_sync_counts on public.reactions;
create trigger reactions_sync_counts
  after insert or delete on public.reactions
  for each row execute function public.sync_reaction_counts();

-- ----------------------------------------------------------------------------
-- Row Level Security
-- ----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.notes enable row level security;
alter table public.threads enable row level security;
alter table public.comments enable row level security;
alter table public.reactions enable row level security;
alter table public.reports enable row level security;

-- profiles：所有人可读昵称/简介；只能改自己的资料；管理员可管理任意资料
drop policy if exists profiles_select_all on public.profiles;
create policy profiles_select_all on public.profiles
  for select using (true);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);

drop policy if exists profiles_update_admin on public.profiles;
create policy profiles_update_admin on public.profiles
  for update using (public.is_admin()) with check (public.is_admin());

-- notes：公开笔记所有人可读；私有笔记仅作者可见；作者可增删改自己的笔记
drop policy if exists notes_select_public_or_own on public.notes;
create policy notes_select_public_or_own on public.notes
  for select using (visibility = 'public' or auth.uid() = user_id);

drop policy if exists notes_insert_own on public.notes;
create policy notes_insert_own on public.notes
  for insert with check (auth.uid() = user_id);

drop policy if exists notes_update_own on public.notes;
create policy notes_update_own on public.notes
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists notes_delete_own on public.notes;
create policy notes_delete_own on public.notes
  for delete using (auth.uid() = user_id);

-- threads：可见帖子所有人可读，隐藏帖子仅管理员可见；作者可发帖/删帖；仅管理员可更新（隐藏/恢复）
drop policy if exists threads_select_visible_or_admin on public.threads;
create policy threads_select_visible_or_admin on public.threads
  for select using (status = 'visible' or public.is_admin());

drop policy if exists threads_insert_own on public.threads;
create policy threads_insert_own on public.threads
  for insert with check (
    auth.uid() = user_id
    and status = 'visible'
    and reply_count = 0
    and like_count = 0
  );

drop policy if exists threads_update_admin on public.threads;
create policy threads_update_admin on public.threads
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists threads_delete_own_or_admin on public.threads;
create policy threads_delete_own_or_admin on public.threads
  for delete using (auth.uid() = user_id or public.is_admin());

-- comments：仅可见帖子下的可见回复对普通用户可见；管理员可见全部；作者可回复/删自己的回复
drop policy if exists comments_select on public.comments;
create policy comments_select on public.comments
  for select using (
    public.is_admin()
    or (
      status = 'visible'
      and exists (
        select 1 from public.threads t
        where t.id = comments.thread_id and t.status = 'visible'
      )
    )
  );

drop policy if exists comments_insert_own on public.comments;
create policy comments_insert_own on public.comments
  for insert with check (
    auth.uid() = user_id
    and status = 'visible'
    and like_count = 0
    and exists (
      select 1 from public.threads t
      where t.id = comments.thread_id and (t.status = 'visible' or public.is_admin())
    )
  );

drop policy if exists comments_update_admin on public.comments;
create policy comments_update_admin on public.comments
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists comments_delete_own_or_admin on public.comments;
create policy comments_delete_own_or_admin on public.comments
  for delete using (auth.uid() = user_id or public.is_admin());

-- reactions：登录用户可读点赞、只能给自己点赞/取消点赞
drop policy if exists reactions_select_all on public.reactions;
create policy reactions_select_all on public.reactions
  for select using (true);

drop policy if exists reactions_insert_own on public.reactions;
create policy reactions_insert_own on public.reactions
  for insert with check (auth.uid() = user_id and kind = 'like');

drop policy if exists reactions_delete_own on public.reactions;
create policy reactions_delete_own on public.reactions
  for delete using (auth.uid() = user_id);

-- reports：登录用户可提交举报；仅管理员可查看和更新处理状态
drop policy if exists reports_insert_own on public.reports;
create policy reports_insert_own on public.reports
  for insert with check (
    auth.uid() = reporter_id
    and status = 'open'
    and resolved_at is null
  );

drop policy if exists reports_select_admin on public.reports;
create policy reports_select_admin on public.reports
  for select using (public.is_admin());

drop policy if exists reports_update_admin on public.reports;
create policy reports_update_admin on public.reports
  for update using (public.is_admin()) with check (public.is_admin());

-- ----------------------------------------------------------------------------
-- 权限授予（RLS 生效前提下的显式授权）
-- ----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select on public.profiles, public.notes, public.threads, public.comments, public.reactions, public.posts to anon;
grant select, insert, update, delete on public.profiles, public.notes, public.threads, public.comments, public.reactions, public.reports, public.posts, public.chapters to authenticated;
grant execute on function public.is_admin() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 初始化管理员（注册账号后执行一次，把邮箱替换为你自己的账号邮箱）
-- ----------------------------------------------------------------------------
-- update public.profiles
--    set role = 'admin'
--  where id = (select id from auth.users where email = 'you@example.com');

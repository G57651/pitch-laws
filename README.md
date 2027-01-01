# 执哨 WHISTLE

足球竞赛规则学习网站，包含十一人制与五人制规则、章节检索、规则讨论、学习笔记、个人中心和 3D 战术演示。

## 本地运行

需要 Node.js 22.12 或更高版本。

```bash
npm ci
npm run dev
```

内容检查、类型检查与静态构建：

```bash
npm run check
npm run build
```

构建产物位于 `dist/`。

## 云端数据

线上站点默认使用 Cloudflare Pages Functions + D1：

- 数据库迁移：`migrations/0001_init.sql`、`migrations/0002_username_auth.sql`、`migrations/0003_account_activity.sql`、`migrations/0004_blog_posts.sql`、`migrations/0005_chapter_overrides.sql`、`migrations/0006_tactic_scenarios.sql`
- Pages 绑定：`DB` → `lwas-db`
- 配置：`wrangler.toml`
- 注册只需用户名和密码，所有注册账号均为普通成员
- 管理员从 `/admin-login` 独立入口登录，凭据由 `ADMIN_USERNAME` 与 `ADMIN_PASSWORD` 配置
- 已同步 2026/27 十一人制与五人制规则书中文条款及原书插图
- 章节页只展示本章原书插图；裁判手势、信号、选位与实践指南集中在 `/figures/11`、`/figures/futsal`
- `/compare` 是唯一展示十一人制 / 五人制双栏条款对比的页面，支持章节与关键词筛选；章节页与目录页只提供入口链接
- `/tactics` 提供 3D 战术沙盘：支持十一人制 / 五人制切换、添加进攻球员 / 防守球员 / 足球、拖动关键帧与共享时间轴回放；未登录用户草稿自动保存在本机，登录用户可保存到云端并导入 / 导出 JSON
- 五人制页面自动使用蓝色主题，十一人制保持绿色主题
- 用户可在“我的主页 → 注销账号”自行永久注销，账号关联数据会被一并清理
- 普通账号连续 90 天未登录或活跃会自动清理，管理员账号不参与自动清理（可通过 `ACCOUNT_RETENTION_DAYS` 调整）
- 管理后台采用博客式后台：总览、规则章节、笔记、注册用户、讨论与回复、举报处理六个模块
  - 规则章节：所见即所得编辑 34 个章节正文（保存后章节页显示后台编辑版，支持撤销与一键恢复原书内容）
  - 注册用户：查看、按 90 天未登录筛选、删除
  - 讨论与回复：编辑/隐藏/删除帖子与回复
  - 笔记：切换公开/私有或删除

`npm run dev` 默认使用浏览器本地演示模式；需要本地联调云端接口时：

```bash
npm run build
npm run db:migrate:local
npm run dev:cloud
```

也可改用 Supabase：运行 `supabase/schema.sql`，并配置 `PUBLIC_SUPABASE_URL`、`PUBLIC_SUPABASE_ANON_KEY`。显式设置 `PUBLIC_BACKEND_MODE=supabase` 可强制使用该模式。

## Cloudflare Pages

- 构建命令：`npm run build`
- 输出目录：`dist`
- 站点地址变量：`SITE_URL=https://lwas.pages.dev`
- 数据库绑定：`DB` → `lwas-db`（D1）
- 管理员凭据：`ADMIN_USERNAME`（变量）与 `ADMIN_PASSWORD`（Cloudflare Secret）

推送到 `main` 分支后，Cloudflare Pages 会自动重新构建并发布。

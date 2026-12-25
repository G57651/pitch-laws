# 球场法则 Pitch Laws

足球竞赛规则学习网站，包含十一人制与五人制规则、章节检索、规则讨论、学习笔记和个人中心。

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

- 数据库迁移：`migrations/0001_init.sql`
- Pages 绑定：`DB` → `lwas-db`
- 配置：`wrangler.toml`
- 首个注册账号自动成为管理员

`npm run dev` 默认使用浏览器本地演示模式；需要本地联调云端接口时：

```bash
npm run build
npx wrangler d1 execute DB --local --file=migrations/0001_init.sql
npm run dev:cloud
```

也可改用 Supabase：运行 `supabase/schema.sql`，并配置 `PUBLIC_SUPABASE_URL`、`PUBLIC_SUPABASE_ANON_KEY`。显式设置 `PUBLIC_BACKEND_MODE=supabase` 可强制使用该模式。

## Cloudflare Pages

- 构建命令：`npm run build`
- 输出目录：`dist`
- 站点地址变量：`SITE_URL=https://lwas.pages.dev`
- 数据库绑定：`DB` → `lwas-db`（D1）

推送到 `main` 分支后，Cloudflare Pages 会自动重新构建并发布。

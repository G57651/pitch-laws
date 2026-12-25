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

## 云端数据（可选）

未配置 Supabase 时，网站自动使用浏览器本地演示模式。需要启用真实多人账号、讨论与笔记时：

1. 在 Supabase 项目中运行 `supabase/schema.sql`。
2. 按文件内注释配置 Auth 回调地址。
3. 在 Cloudflare Pages 中配置 `PUBLIC_SUPABASE_URL` 与 `PUBLIC_SUPABASE_ANON_KEY`，然后重新部署。

## Cloudflare Pages

- 构建命令：`npm run build`
- 输出目录：`dist`
- 站点地址变量：`SITE_URL=https://pitch-laws.pages.dev`

推送到 `main` 分支后，Cloudflare Pages 会自动重新构建并发布。

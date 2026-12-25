import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';

const root = process.cwd();
const errors = [];
const warnings = [];
const REQUIRED = [
  'number',
  'slug',
  'title',
  'summary',
  'keyPoints',
  'newRules',
  'compare',
  'tags',
  'readMinutes',
  'edition',
  'updatedAt',
  'status',
  'officialUrl',
];
const ALLOWED_STATUS = new Set(['summary', 'official', 'draft']);
const HEADING_RE = /^##\s+(.+?)\s*\{#([\w-]+)\}\s*$/;

const chaptersByMode = { '11': [], futsal: [] };

for (const mode of ['11', 'futsal']) {
  const dir = path.join(root, 'src/content/laws', mode);
  if (!fs.existsSync(dir)) {
    errors.push(`${mode}: 内容目录不存在 ${dir}`);
    continue;
  }
  const files = fs.readdirSync(dir).filter((file) => file.endsWith('.md')).sort();
  if (files.length !== 17) {
    errors.push(`${mode}: 应有 17 章，实际 ${files.length} 章`);
  }

  const numbers = new Map();
  const slugs = new Set();

  for (const file of files) {
    const rel = `${mode}/${file}`;
    const raw = fs.readFileSync(path.join(dir, file), 'utf8');
    const { data, content } = matter(raw);

    for (const key of REQUIRED) {
      if (!(key in data)) errors.push(`${rel}: 缺少 frontmatter 字段 ${key}`);
    }

    if (typeof data.number !== 'number' || data.number < 1 || data.number > 17) {
      errors.push(`${rel}: number 必须是 1–17 的整数`);
    } else {
      const other = numbers.get(data.number);
      if (other) errors.push(`${rel}: 章节编号 ${data.number} 与 ${other} 重复`);
      numbers.set(data.number, file);
    }

    if (typeof data.slug !== 'string' || !/^[a-z0-9-]+$/.test(data.slug)) {
      errors.push(`${rel}: slug 只能包含小写字母、数字和连字符`);
    } else {
      if (slugs.has(data.slug)) errors.push(`${rel}: slug 重复 ${data.slug}`);
      slugs.add(data.slug);
    }

    if (!file.startsWith(String(data.number).padStart(2, '0')) && !/^\d{2}-/.test(file)) {
      warnings.push(`${rel}: 文件名未以两位章节序号开头`);
    }

    if (typeof data.title !== 'string' || data.title.trim().length < 1) errors.push(`${rel}: title 不能为空`);
    if (typeof data.summary !== 'string' || data.summary.trim().length < 20) {
      errors.push(`${rel}: summary 至少需要 20 个字`);
    } else if (data.summary.length > 220) {
      warnings.push(`${rel}: summary 较长（${data.summary.length} 字），首页卡片可能被截断`);
    }
    if (!Array.isArray(data.keyPoints) || data.keyPoints.length < 3) {
      errors.push(`${rel}: keyPoints 至少需要 3 条`);
    }
    if (!Array.isArray(data.newRules)) errors.push(`${rel}: newRules 必须是数组`);
    if (typeof data.compare !== 'string' || data.compare.trim().length < 8) {
      errors.push(`${rel}: compare 至少需要 8 个字`);
    }
    if (data.compare && !/十一人制|五人制/.test(data.compare)) {
      warnings.push(`${rel}: compare 未提到十一人制或五人制`);
    }
    if (!Array.isArray(data.tags) || data.tags.length < 1) errors.push(`${rel}: tags 至少需要 1 个`);
    if (typeof data.readMinutes !== 'number' || data.readMinutes < 1 || data.readMinutes > 20) {
      warnings.push(`${rel}: readMinutes 异常（${data.readMinutes}）`);
    }
    if (data.edition !== '2026/27') warnings.push(`${rel}: edition 为 ${data.edition}，不是 2026/27`);
    if (!ALLOWED_STATUS.has(data.status)) errors.push(`${rel}: status 必须是 summary / official / draft`);
    if (!data.updatedAt || Number.isNaN(new Date(data.updatedAt).getTime())) {
      errors.push(`${rel}: updatedAt 不是有效日期`);
    }
    if (typeof data.officialUrl !== 'string' || !data.officialUrl.startsWith('https://')) {
      errors.push(`${rel}: officialUrl 必须是 https 链接`);
    }

    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const sectionIds = [];
    let intro = '';
    let inSection = false;
    for (const line of lines) {
      const match = HEADING_RE.exec(line);
      if (match) {
        sectionIds.push(match[2]);
        inSection = true;
        continue;
      }
      if (!inSection) intro += `${line}\n`;
      if (/^##\s+/.test(line) && !match) {
        errors.push(`${rel}: 存在缺少 {#id} 的二级标题 → ${line.trim()}`);
      }
    }
    if (intro.trim()) warnings.push(`${rel}: 存在首个二级标题之前的导读内容（会渲染为 intro）`);
    if (sectionIds.length < 3) errors.push(`${rel}: 至少需要 3 个带 {#id} 的小节`);
    const dup = sectionIds.filter((id, index) => sectionIds.indexOf(id) !== index);
    if (dup.length) errors.push(`${rel}: 小节 id 重复：${Array.from(new Set(dup)).join(', ')}`);
    if (!/<blockquote>/.test(content) && !/^>\s/m.test(content)) {
      warnings.push(`${rel}: 建议至少包含一段引用提示（> ...）`);
    }

    chaptersByMode[mode].push({
      rel,
      number: data.number,
      slug: data.slug,
      title: data.title,
      newRules: Array.isArray(data.newRules) ? data.newRules.length : 0,
      sections: sectionIds.length,
    });
  }

  for (let i = 1; i <= 17; i += 1) {
    if (!numbers.has(i)) errors.push(`${mode}: 缺少第 ${i} 章`);
  }

  // 对照 law-map.ts 热点
  const mapSrc = fs.readFileSync(path.join(root, 'src/data/law-map.ts'), 'utf8');
  const marker = mode === '11' ? "'11': [" : 'futsal: [';
  const start = mapSrc.indexOf(marker);
  if (start < 0) {
    errors.push(`law-map.ts: 未找到 ${mode} 热点配置`);
  } else {
    const rest = mapSrc.slice(start + marker.length);
    const end = rest.indexOf('],');
    const block = end >= 0 ? rest.slice(0, end) : rest;
    const spots = Array.from(block.matchAll(/slug:\s*'([\w-]+)'/g)).map((m) => m[1]);
    if (spots.length !== 17) errors.push(`law-map.ts: ${mode} 热点数量为 ${spots.length}，应为 17`);
    const chapterSlugs = new Set(slugs);
    for (const spotSlug of spots) {
      if (!chapterSlugs.has(spotSlug)) errors.push(`law-map.ts: ${mode} 热点 slug 无对应章节 → ${spotSlug}`);
    }
    for (const slug of chapterSlugs) {
      if (!spots.includes(slug)) errors.push(`law-map.ts: ${mode} 章节缺少球场热点 → ${slug}`);
    }
  }
}

for (const mode of ['11', 'futsal']) {
  const list = chaptersByMode[mode];
  const withNewRules = list.filter((item) => item.newRules > 0);
  const totalNewRules = withNewRules.reduce((sum, item) => sum + item.newRules, 0);
  const sections = list.reduce((sum, item) => sum + item.sections, 0);
  console.log(
    `${mode === '11' ? '十一人制' : '五人制  '}: ${list.length} 章 · ${sections} 个小节 · ${withNewRules.length} 章含新规（共 ${totalNewRules} 条）`,
  );
}

if (warnings.length) {
  console.log(`\n提示（${warnings.length} 条，不阻断构建）：`);
  for (const warning of warnings) console.log(`  - ${warning}`);
}

if (errors.length) {
  console.error(`\n内容检查失败，共 ${errors.length} 个问题：`);
  for (const error of errors) console.error(`  ✗ ${error}`);
  process.exit(1);
}

console.log('\n✓ 内容检查通过：34 章、frontmatter、小节 ID 与球场热点全部一致。');

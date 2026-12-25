#!/usr/bin/env python3
"""Merge extracted book text and figures into the existing chapter markdown files."""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = json.loads((ROOT / 'scripts/pdf-sync/extracted/book-content.json').read_text(encoding='utf-8'))
CONTENT = ROOT / 'src/content/laws'

TITLES = {
    '11': [
        '比赛场地', '比赛用球', '队员', '队员装备', '裁判员', '其他比赛官员',
        '比赛时间', '比赛开始与恢复', '比赛进行与停止', '确定比赛结果',
        '越位', '犯规与不正当行为', '任意球', '罚球点球', '界外球', '球门球', '角球',
    ],
    'futsal': [
        '比赛场地', '球', '队员', '队员装备', '裁判员', '其他比赛官员',
        '比赛时间', '比赛开始与恢复', '比赛进行与停止', '确定比赛结果',
        '越位', '犯规与不正当行为', '任意球', '罚球点球', '踢界外球', '掷球门球', '角球',
    ],
}

def md_escape(text: str) -> str:
    return text.replace('|', '\\|').replace('\n', ' ').strip()


def paragraph_to_md(text: str) -> str:
    text = text.strip()
    if not text:
        return ''
    if text.startswith('•'):
        body = text.lstrip('•').strip()
        if not body:
            return ''
        return f'- {body}'
    return text


def split_frontmatter(raw: str):
    match = re.match(r'^---\n(.*?)\n---\n(.*)$', raw, re.S)
    if not match:
        raise ValueError('missing frontmatter')
    return match.group(1), match.group(2)


def build_section(mode: str, chapter: int, section: dict, images: list) -> str:
    number = section['number']
    title = f'{number}. {section["title"]}' if number else section['title']
    slug = f'{mode}-c{chapter:02d}-s{number:02d}'
    lines = [f'## {title} {{#{slug}}}', '']
    for paragraph in section['paragraphs']:
        line = paragraph_to_md(paragraph)
        if line:
            lines.append(line)
            lines.append('')
    for image in images:
        lines.append(f'![{image["caption"]}]({image["src"]})')
        lines.append('')
        lines.append(f'> 原书插图 · {image["caption"]}（PDF 第 {image["page"]} 页）')
        lines.append('')
    return '\n'.join(lines).rstrip()


def build_extra_section(mode: str, chapter: int, title: str, anchor: str, images: list) -> str:
    lines = [f'## {title} {{#{mode}-c{chapter:02d}-{anchor}}}', '']
    for image in images:
        lines.append(f'![{image["caption"]}]({image["src"]})')
        lines.append('')
        lines.append(f'> 原书插图 · {image["caption"]}（PDF 第 {image["page"]} 页）')
        lines.append('')
    lines.append('对照条款与详细判罚请见本页上方「原书条款全文」与下方「条款对比」。')
    return '\n'.join(lines)


def build_compare_section(mode: str, chapter: int) -> str:
    own_sections = DATA['11'][str(chapter)]['sections']
    other_sections = DATA['futsal'][str(chapter)]['sections']
    rows = []
    for section in own_sections:
        if not section['number']:
            continue
        match = next((s for s in other_sections if s['number'] == section['number']), None)
        own_excerpt = md_escape(' '.join(section['paragraphs'])[:120])
        other_excerpt = md_escape(' '.join(match['paragraphs'])[:120]) if match else '—'
        rows.append(f'| {section["number"]}. {md_escape(section["title"])} | {own_excerpt} | {other_excerpt} |')
    if not rows:
        rows.append('| — | 见「原书条款全文」 | 见五人制对应章节 |')
    lines = [
        f'## 十一人制 / 五人制条款对比 {{#{mode}-c{chapter:02d}-compare}}',
        '',
        f'把十一人制第 {chapter} 章《{TITLES["11"][chapter - 1]}》与五人制第 {chapter} 章《{TITLES["futsal"][chapter - 1]}》按条款序号并列对照。',
        '',
        '| 条款 | 十一人制（原书 2026/27） | 五人制（原书 2026/27） |',
        '| --- | --- | --- |',
    ]
    lines.extend(rows)
    lines.extend([
        '',
        f'> 完整逐条对照与关键字筛选：[打开条款对比页](/compare?chapter={chapter})',
        '',
        f'- [查看十一人制第 {chapter} 章《{TITLES["11"][chapter - 1]}》](/laws/11/{DATA["11"][str(chapter)]["slug"]}/)',
        f'- [查看五人制第 {chapter} 章《{TITLES["futsal"][chapter - 1]}》](/laws/futsal/{DATA["futsal"][str(chapter)]["slug"]}/)',
        '',
    ])
    return '\n'.join(lines)


def main():
    for mode in ['11', 'futsal']:
        for chapter in range(1, 18):
            path = CONTENT / mode / f'{chapter:02d}-{DATA[mode][str(chapter)]["slug"]}.md'
            raw = path.read_text(encoding='utf-8')
            header, body = split_frontmatter(raw)
            source = '刘乐译制、韩晓光审校（2026/27 规则书）' if mode == '11' else 'FIFA 2026/27 中英对照（中文翻译）'
            header = re.sub(r'^status:.*$', 'status: official', header, flags=re.M)
            if 'source:' not in header:
                header += f'\nsource: {source}'
            if 'bookPages:' not in header:
                pages = DATA[mode][str(chapter)]['pages']
                header += f'\nbookPages: [{pages[0]}, {pages[-1]}]'
            body = body.replace('内容状态：摘要整理', '内容状态：原书条款同步')
            body = body.replace('本章为 2026/27 规则要点摘要整理，并非官方逐字译文。', '本章已同步 2026/27 规则书中文条款及原书插图。')

            title = TITLES[mode][chapter - 1]
            sections = DATA[mode][str(chapter)]['sections']
            images_by_page = {}
            for item in DATA['images'][mode].get(str(chapter), []):
                images_by_page.setdefault(item['page'], []).append(item)
            section_md = []
            for section in sections:
                imgs = images_by_page.get(section['page'], [])
                section_md.append(build_section(mode, chapter, section, imgs))
            extra_images = DATA['images'][mode].get('guidelines' if mode == '11' else 'signals', [])
            if extra_images:
                section_md.append(build_extra_section(
                    mode, chapter,
                    '裁判员实践指南与官方信号图示' if mode == '11' else '裁判员与其他比赛官员信号图示',
                    'figures', extra_images,
                ))
            compare_md = build_compare_section(mode, chapter)
            book_md = '\n\n'.join([
                f'## 原书条款全文 · 第 {chapter} 章《{title}》 {{#{mode}-c{chapter:02d}-full}}',
                '',
                f'以下条款与插图摘自《{"足球规则 2026/27" if mode == "11" else "Futsal Laws of the Game 2026-27 中英对照"}》（原书 {"第 " + str(DATA[mode][str(chapter)]["pages"][0]) + "–" + str(DATA[mode][str(chapter)]["pages"][-1]) + " 页"}）。',
                '',
                *section_md,
                '',
                compare_md,
            ])
            body = body.rstrip() + '\n\n' + book_md.rstrip() + '\n'
            path.write_text(f'---\n{header}\n---\n{body}', encoding='utf-8')
    print('built', 34, 'chapters; total bytes', sum(
        p.stat().st_size for p in CONTENT.rglob('*.md')))


if __name__ == '__main__':
    main()

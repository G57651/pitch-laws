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


def image_block(image: dict) -> list:
    return [
        f'![{image["caption"]}]({image["src"]})',
        '',
        f'> 原书插图 · {image["caption"]}（原书第 {image["page"]} 页）',
        '',
    ]


# Where the book prints each figure, expressed as (section number, paragraph index
# inside that section) so the figure lands in the same place as on the printed page.
FIGURE_ANCHORS = {
    ('11', 1): {24: (3, 0), 26: (10, 4)},
    ('11', 5): {40: (6, 0), 41: (6, 6)},
    ('11', 6): {45: (6, 0), 46: (6, 8)},
    ('11', 12): {59: (1, 4)},
    ('futsal', 1): {17: (3, 0), 18: (3, 4), 23: (9, 4), 24: (10, 3)},
    ('futsal', 8): {64: (2, 5)},
    ('futsal', 12): {86: (2, 2)},
    ('futsal', 13): {95: (2, 3), 99: (2, 12)},
}


def build_section(mode: str, chapter: int, section: dict, images: list) -> str:
    number = section['number']
    title = f'{number}. {section["title"]}' if number else section['title']
    slug = f'{mode}-c{chapter:02d}-s{number:02d}'
    anchors = FIGURE_ANCHORS.get((mode, chapter), {})
    by_position = {}
    for image in images:
        if image['page'] not in anchors:
            continue
        section_number, position = anchors[image['page']]
        if section_number == number:
            by_position[position] = image
    lines = [f'## {title} {{#{slug}}}', '']
    paragraphs = [paragraph_to_md(p) for p in section['paragraphs']]
    paragraphs = [line for line in paragraphs if line]
    for index, line in enumerate(paragraphs):
        lines.append(line)
        lines.append('')
        if index in by_position:
            lines.extend(image_block(by_position[index]))
    for position in sorted(by_position):
        if position >= len(paragraphs):
            lines.extend(image_block(by_position[position]))
    return '\n'.join(lines).rstrip()


def build_figures_note(mode: str, chapter: int, images: list) -> str:
    lines = [f'## 本章原书插图 {{#{mode}-c{chapter:02d}-figures}}', '']
    if images:
        lines.append('本章插图已按原书位置插入对应条款，图注与原书页码一并保留：')
        lines.append('')
        for image in images:
            lines.append(f'- [{image["caption"]}](/figures/{mode}#law-{chapter}) · 原书第 {image["page"]} 页')
        lines.append('')
    else:
        lines.append('本章原书没有插图。')
        lines.append('')
    lines.extend([
        '裁判员手势、助理裁判员信号、选位与实践指南等跨章节图示，已整理到独立图示页：',
        '',
        f'- [查看{"十一人制" if mode == "11" else "五人制"}原书图示](/figures/{mode})',
        f'- [打开第 {chapter} 章条款对比](/compare?chapter={chapter})',
        '',
    ])
    return '\n'.join(lines).rstrip()


def strip_generated(body: str) -> str:
    """Drop anything appended by earlier runs so rebuilding is idempotent."""
    marker = re.search(r'^## 原书条款全文 · 第 \d+ 章', body, re.M)
    if marker:
        body = body[:marker.start()]
    return body.rstrip()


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
            body = strip_generated(body)

            title = TITLES[mode][chapter - 1]
            sections = DATA[mode][str(chapter)]['sections']
            chapter_images = DATA['images'][mode].get(str(chapter), [])
            section_md = [
                build_section(mode, chapter, section, chapter_images)
                for section in sections
            ]
            book_md = '\n\n'.join([
                f'## 原书条款全文 · 第 {chapter} 章《{title}》 {{#{mode}-c{chapter:02d}-full}}',
                '',
                f'以下条款摘自《{"足球规则 2026/27" if mode == "11" else "Futsal Laws of the Game 2026-27 中英对照"}》（原书 {"第 " + str(DATA[mode][str(chapter)]["pages"][0]) + "–" + str(DATA[mode][str(chapter)]["pages"][-1]) + " 页"}），文字与图片均取自刘乐译制、韩晓光审校的中文版本，仅用于学习交流。',
                '',
                *section_md,
                '',
                build_figures_note(mode, chapter, chapter_images),
            ])
            body = body.rstrip() + '\n\n' + book_md.rstrip() + '\n'
            path.write_text(f'---\n{header}\n---\n{body}', encoding='utf-8')
    print('built', 34, 'chapters; total bytes', sum(
        p.stat().st_size for p in CONTENT.rglob('*.md')))


if __name__ == '__main__':
    main()

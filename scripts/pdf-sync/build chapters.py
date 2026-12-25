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
def page_number(image: dict) -> int:
    return int(str(image['page']).split('-')[0]) if str(image['page']).isdigit() else int(re.match(r'\d+', str(image['page'])).group())


def owner_section(sections: list, page_no: int, chapter_pages: list) -> int:
    """Which section owns a figure/table printed on PDF page page_no."""
    ordered = sorted(sections, key=lambda s: (s['page'], s['number']))
    current = ordered[0]['number'] if ordered else 0
    for idx, sec in enumerate(ordered):
        start = sec['page']
        end = ordered[idx + 1]['page'] if idx + 1 < len(ordered) else chapter_pages[1] + 1
        if start <= page_no < end:
            current = sec['number']
            # stay on this section for remaining blocks on the same page boundary
            break
        current = sec['number']
    return current


def image_md(image: dict) -> str:
    return '\n'.join([
        f'![{image["caption"]}]({image["src"]})',
        '',
        f'> 原书插图 · {image["caption"]}（原书第 {image["page"]} 页）',
    ])


def table_md(table: dict) -> str:
    def cell(v: str) -> str:
        return v.replace('|', '\\|').replace('\n', ' ').strip()

    lines = [
        f'**{table["title"]}**',
        '',
        '| ' + ' | '.join(cell(h) for h in table['headers']) + ' |',
        '| ' + ' | '.join('---' for _ in table['headers']) + ' |',
    ]
    for row in table['rows']:
        padded = list(row) + [''] * (len(table['headers']) - len(row))
        lines.append('| ' + ' | '.join(cell(v) for v in padded[:len(table['headers'])]) + ' |')
    pages = table['pages']
    label = f'{pages[0]}' if len(pages) == 1 else f'{pages[0]}–{pages[-1]}'
    lines += ['', f'> 原书表格 · {table["title"]}（原书第 {label} 页）']
    return '\n'.join(lines)


def build_section(mode: str, chapter: int, section: dict, placements: dict) -> str:
    number = section['number']
    title = f'{number}. {section["title"]}' if number else section['title']
    slug = f'{mode}-c{chapter:02d}-s{number:02d}'
    items = placements.get(number, [])
    lines = [f'## {title} {{#{slug}}}', '']
    emitted = set()
    ordered = sorted(enumerate(items), key=lambda t: (t[1][0], t[1][1], t[0]))
    for key, (pg, top, idx, md) in ordered:
        if idx < 0:
            lines.extend([md, ''])
            emitted.add(key)
    for i, paragraph in enumerate(section['paragraphs']):
        line = paragraph_to_md(paragraph)
        if line:
            lines.append(line)
            lines.append('')
        for key, (pg, top, idx, md) in ordered:
            if idx == i and key not in emitted:
                lines.extend([md, ''])
                emitted.add(key)
    for key, (pg, top, idx, md) in ordered:
        if key not in emitted:
            lines.extend([md, ''])
    return '\n'.join(lines).rstrip()


def collect_blocks(mode: str, chapter: int, sections: list, images: list, tables: list) -> dict:
    chapter_pages = DATA[mode][str(chapter)]['pages']
    placements = {}
    for image in images:
        page_no = int(re.match(r'\d+', str(image['page'])).group())
        top = float(image.get('top', chapter_pages[0]))
        owner, para_idx = locate_block(sections, page_no, top, chapter_pages)
        placements.setdefault(owner, []).append((page_no, top, para_idx, image_md(image)))
    for table in tables:
        top = float(table.get('top', 377))
        owner, para_idx = locate_block(sections, table['pages'][0], top, chapter_pages)
        placements.setdefault(owner, []).append((table['pages'][0], top, para_idx, table_md(table)))
    return placements


def locate_block(sections: list, page_no: int, top: float, chapter_pages: list) -> tuple:
    """Place a figure/table where it sits on its printed page: after the nearest
    preceding paragraph on that same page, or at the start of the section owning
    that page when the figure opens the page."""
    # find section that owns this page (section whose range contains page_no)
    owner = sections[0]['number'] if sections else 0
    ordered = sections
    for i, sec in enumerate(ordered):
        start_p = sec['page']
        end_p = ordered[i + 1]['page'] if i + 1 < len(ordered) else chapter_pages[1] + 1
        if start_p <= page_no < end_p:
            owner = sec['number']
            break
    else:
        # figure printed on the continuation page of a section that started earlier
        for sec in ordered:
            positions = sec.get('positions', [])
            for p, _y in positions:
                if p == page_no:
                    owner = sec['number']
                    break
    sec = next((s for s in ordered if s['number'] == owner), ordered[0] if ordered else None)
    if not sec:
        return owner, -1
    prev_idx = -1
    for idx, (p, y) in enumerate(sec.get('positions', [])):
        if p == page_no and y < top - 2:
            prev_idx = idx
    if prev_idx >= 0:
        return owner, prev_idx
    # figure opens the page -> put it before the first paragraph that lies on this page
    first_on_page = -1
    for idx, (p, _y) in enumerate(sec.get('positions', [])):
        if p == page_no:
            first_on_page = idx
            break
    return owner, (first_on_page - 1) if first_on_page > 0 else -1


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
            chapter_tables = DATA.get('tables', {}).get(mode, {}).get(str(chapter), [])
            media_blocks = collect_blocks(mode, chapter, sections, chapter_images, chapter_tables)
            section_md = [
                build_section(mode, chapter, section, media_blocks)
                for section in sections
            ]
            book_md = '\n\n'.join([
                f'## 原书条款全文 · 第 {chapter} 章《{title}》 {{#{mode}-c{chapter:02d}-full}}',
                '',
                f'以下条款摘自《{"足球规则 2026/27" if mode == "11" else "Futsal Laws of the Game 2026-27 中英对照"}》（原书 {"第 " + str(DATA[mode][str(chapter)]["pages"][0]) + "–" + str(DATA[mode][str(chapter)]["pages"][-1]) + " 页"}），文字与图片均取自刘乐译制、韩晓光审校的中文版本，仅用于学习交流。',
                '',
                *section_md,
            ])
            body = body.rstrip() + '\n\n' + book_md.rstrip() + '\n'
            path.write_text(f'---\n{header}\n---\n{body}', encoding='utf-8')
    print('built', 34, 'chapters; total bytes', sum(
        p.stat().st_size for p in CONTENT.rglob('*.md')))


if __name__ == '__main__':
    main()

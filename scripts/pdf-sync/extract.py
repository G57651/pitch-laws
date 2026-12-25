#!/usr/bin/env python3
import json
import re
import unicodedata
from pathlib import Path

import fitz
from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'scripts' / 'pdf-sync' / 'extracted'
IMAGES = ROOT / 'public' / 'book'
OUT.mkdir(parents=True, exist_ok=True)
IMAGES.mkdir(parents=True, exist_ok=True)

PDF11 = Path('/Users/a0629/Downloads/足球规则26-27.pdf')
PDFFUTSAL = Path('/Users/a0629/Downloads/Futsal_Laws_of_the_Game_2026-27_中英对照.pdf')

SLUGS = {
    '11': [
        'the-field-of-play', 'the-ball', 'the-players', 'the-players-equipment',
        'the-referee', 'the-other-match-officials', 'the-duration-of-the-match',
        'the-start-and-restart-of-play', 'the-ball-in-and-out-of-play',
        'determining-the-outcome-of-a-match', 'offside', 'fouls-and-misconduct',
        'free-kicks', 'the-penalty-kick', 'the-throw-in', 'the-goal-kick',
        'the-corner-kick',
    ],
    'futsal': [
        'the-pitch', 'the-ball', 'the-players', 'the-players-equipment',
        'the-referees', 'the-other-match-officials', 'the-duration-of-the-match',
        'the-start-and-restart-of-play', 'the-ball-in-and-out-of-play',
        'determining-the-outcome-of-a-match', 'offside', 'fouls-and-misconduct',
        'free-kicks', 'the-penalty-kick', 'the-kick-in', 'the-goal-clearance',
        'the-corner-kick',
    ],
}

RANGES = {
    '11': {
        1: (23, 27), 2: (28, 29), 3: (30, 33), 4: (34, 36), 5: (37, 42),
        6: (43, 46), 7: (47, 48), 8: (49, 50), 9: (51, 51), 10: (52, 54),
        11: (55, 57), 12: (58, 65), 13: (66, 67), 14: (68, 70), 15: (71, 72),
        16: (73, 74), 17: (75, 76),
        'changes': (84, 97), 'glossary': (98, 104), 'guidelines': (105, 120),
    },
    'futsal': {
        1: (16, 26), 2: (28, 29), 3: (31, 36), 4: (38, 43), 5: (45, 51),
        6: (53, 57), 7: (59, 61), 8: (63, 65), 9: (67, 67), 10: (69, 72),
        11: (74, 74), 12: (76, 92), 13: (94, 104), 14: (106, 111), 15: (113, 114),
        16: (116, 117), 17: (119, 120),
        'notes': (11, 14), 'signals': (134, 147), 'positioning': (150, 166),
        'amendments': (201, 231),
    },
}

DIAGRAM_PAGES = {
    '11': {
        1: [24, 26], 5: [40, 41], 6: [45, 46], 12: [59],
        13: [66], 14: [70], 'guidelines': [108, 109, 110, 111, 116, 117, 118, 119],
    },
    'futsal': {
        1: [17, 18, 23, 24], 5: [51], 8: [64], 12: [86, 87, 95, 103, 104],
        13: [99], 14: [111], 'signals': [134, 135, 136, 138, 139, 140, 141, 142, 143, 144, 145, 146, 147],
        'positioning': [150, 151, 152, 153, 154, 155, 156, 157, 158, 159, 160, 161, 162, 163, 164, 165, 166],
    },
}

DIAGRAM_LABELS = {
    '11': {
        24: '十一人制比赛场地标线与尺寸示意图',
        26: '球门尺寸与门柱位置示意图',
        28: '比赛用球规格与材质示意图',
        40: '裁判员标准手势图示（一）',
        41: '裁判员标准手势图示（二）',
        45: '助理裁判员标准旗示图示',
        46: '附加助理裁判员信号图示',
        59: '手球判罚示意图',
        66: '任意球程序示意图',
        70: '罚球点球程序示意图',
        106: '选位、移动与团队配合示意图',
        107: '助理裁判员与附加助理裁判员选位示意图',
        108: '任意球选位示意图',
        109: '进球/未进球选位示意图',
        110: '守门员发球选位示意图',
        111: '点球决胜选位示意图',
        116: '越位判罚示意图（一）',
        117: '越位判罚示意图（二）',
        118: '越位判罚示意图（三）',
        119: '越位判罚示意图（四）',
    },
    'futsal': {
        17: '五人制场地标线示意图',
        18: '五人制场地尺寸与测量示意图',
        23: '五人制球门尺寸示意图',
        24: '球门移动与进球判定示意图',
        51: '视频支持（VS）流程示意图',
        64: '坠球位置示意图',
        86: '球门有人防守与无人防守示意图',
        87: '累计犯规与减员示意图',
        95: '任意球站位示意图',
        99: '第6次累计犯规起的直接任意球（DFKSAF）示意图',
        103: 'DFKSAF 汇总表',
        104: 'DFKSAF 判罚结果示意图',
        110: '罚球点球处理汇总表',
        111: '罚球点球程序示意图',
        134: '裁判员与其他比赛官员信号（一）',
        135: '踢界外球与角球信号',
        136: '四秒计时信号',
        138: '累计犯规后有利信号',
        139: '累计犯规信号',
        140: '累计犯规编号信号（1–6）',
        141: '累计犯规编号信号（7–12）',
        142: '累计犯规编号信号（13–17）',
        143: '累计犯规编号信号（18–30）',
        144: '累计犯规编号信号（31–84）',
        145: '自摆乌龙信号',
        146: '助理裁判员信号',
        147: '第四裁判员信号',
        150: '特定场景选位（一）',
        151: '掷球门球选位',
        152: '角球选位',
        153: '任意球选位（一）',
        154: '任意球选位（二）',
        155: '罚球点球选位',
        156: '10米 DFKSAF 选位',
        157: '非10米 DFKSAF 选位（一）',
        158: '非10米 DFKSAF 选位（二）',
        159: '踢界外球选位（一）',
        160: '踢界外球选位（二）',
        161: '点球决胜选位（一）',
        162: '点球决胜选位（二）',
        163: '更换场地选位',
        164: '裁判员与第三裁判员协作选位',
        165: '裁判员与第三裁判员协作选位（二）',
        166: '第三或第四裁判员选位',
    },
}

SECTION_RE_11 = re.compile(r'^(\d{1,2})\s*[.、]\s*(.{2,30})$')
SECTION_RE_FUT = re.compile(r'^(\d{1,2})\s+([^\s].{1,26})$')


def clean_text(text: str) -> str:
    text = unicodedata.normalize('NFKC', text)
    text = text.replace('\u00a0', ' ').replace('\u200b', '').replace('\u0007', '')
    text = re.sub(r'[ \t]+', ' ', text)
    return text.strip()


def read_lines_11(page):
    data = page.get_text('dict', clip=fitz.Rect(0, 72, page.rect.width, 552))
    lines = []
    for block in data['blocks']:
        if block.get('type') != 0:
            continue
        block_lines = []
        for line in block['lines']:
            spans = [
                span for span in line['spans']
                if 8.5 <= span['size'] <= 9.6 and span['color'] == 0x467082 and span['text'].strip()
            ]
            if not spans:
                continue
            x = min(span['bbox'][0] for span in spans)
            y = min(span['bbox'][1] for span in spans)
            text = clean_text(''.join(span['text'] for span in sorted(spans, key=lambda s: s['bbox'][0])))
            if text and not (re.fullmatch(r'\d{1,3}', text) and y > 550):
                block_lines.append((x, y, text, spans))
        for index, item in enumerate(block_lines):
            if item is None:
                continue
            x, y, text, spans = item
            if re.fullmatch(r'\d{1,2}\s*\.', text) and any(
                span['font'] in ('MinionPro-Bold', 'AdobeHeitiStd-Regular') for span in spans
            ):
                following = block_lines[index + 1] if index + 1 < len(block_lines) else None
                if following and abs(following[1] - y) < 6 and following[0] > x:
                    lines.append((x, y, f'{text} {following[2]}'))
                    block_lines[index + 1] = None
                    continue
            if block_lines[index] is not None:
                lines.append((x, y, text))
    lines.sort(key=lambda item: (0 if item[0] < 420 else 1, round(item[1] / 8), item[0]))
    return lines


def read_lines_futsal(page):
    data = page.get_text('dict', clip=fitz.Rect(470, 60, page.rect.width - 10, 548))
    lines = []
    for block in data['blocks']:
        if block.get('type') != 0:
            continue
        for line in block['lines']:
            spans = [
                span for span in line['spans']
                if 7.8 <= span['size'] <= 9.6 and span['color'] in (0, 0x5291) and span['text'].strip()
            ]
            if not spans:
                continue
            x = min(span['bbox'][0] for span in spans)
            y = min(span['bbox'][1] for span in spans)
            text = clean_text(''.join(span['text'] for span in spans))
            if not text:
                continue
            if re.fullmatch(r'\d{1,3}', text) and y < 30:
                continue
            if '五人制足球竞赛规则' in text and '2026' in text:
                continue
            if re.search(r'第\s*\d+\s*章', text) and y > 400:
                continue
            lines.append((x, y, text))
    lines.sort(key=lambda item: (round(item[1] / 7), item[0]))
    return lines


def join_continuations(blocks):
    out = []
    for text in blocks:
        text = text.strip()
        if not text:
            continue
        if text == '•':
            if out:
                out[-1] += ' •'
            else:
                out.append('•')
            continue
        if out and out[-1].endswith('•'):
            if text.startswith('最短') or text.startswith('最长') or text.startswith('最小') or text.startswith('最大'):
                out[-1] = out[-1][:-1].rstrip() + ' ' + text
            else:
                out[-1] = out[-1][:-1].rstrip() + ' • ' + text
            continue
        if out and not out[-1].endswith(('：', ':', '。', '；', ';')) and not out[-1].startswith('•') and not text.startswith('•'):
            if re.search(r'[A-Za-z0-9米码厘米%]$', out[-1]) and re.match(r'^[A-Za-z0-9（(最小最大]', text):
                out[-1] += text
                continue
            if re.search(r'[，、,（(]$', out[-1]):
                out[-1] += text
                continue
            if len(out[-1]) > 20 and re.search(r'[\u4e00-\u9fff]$', out[-1]) and re.match(r'^[\u4e00-\u9fff]', text):
                # Only merge if previous line looks like a wrapped paragraph, not a complete sentence.
                if not re.search(r'[。！？：:]$', out[-1]):
                    out[-1] += text
                    continue
        out.append(text)
    return out


def extract_chapter(doc, mode, chapter):
    start, end = RANGES[mode][chapter]
    reader = read_lines_11 if mode == '11' else read_lines_futsal
    sect_re = SECTION_RE_11 if mode == '11' else SECTION_RE_FUT
    sections = []
    current = {'number': 0, 'title': '总则', 'texts': []}
    page_mapping = {}

    for pno in range(start, end + 1):
        lines = reader(doc[pno - 1])
        for x, y, text in lines:
            m = sect_re.match(text)
            if m and 1 <= int(m.group(1)) <= 20 and len(m.group(2)) <= 24:
                num = int(m.group(1))
                if num == current['number'] + 1:
                    sections.append(current)
                    current = {'number': num, 'title': clean_text(m.group(2)), 'texts': []}
                    page_mapping[str(num)] = pno
                    continue
            current['texts'].append(text)
    sections.append(current)
    result = []
    for section in sections:
        if not section['texts'] and section['number'] == 0:
            continue
        result.append({
            'number': section['number'],
            'title': section['title'],
            'page': page_mapping.get(str(section['number']), start),
            'paragraphs': join_continuations(section['texts']),
        })
    return result


def crop_diagram(page, mode, pno):
    w, h = page.rect.width, page.rect.height
    if mode == '11':
        if pno == 24:
            return fitz.Rect(30, 65, 360, 468)
        if pno == 26:
            return fitz.Rect(440, 70, 830, 230)
        if pno == 40:
            return fitz.Rect(440, 62, 830, 360)
        if pno == 41:
            return fitz.Rect(440, 62, 830, 285)
        if pno in (45, 46):
            return fitz.Rect(440, 62, 830, 545)
        if pno in (59, 66, 70):
            return fitz.Rect(440, 70, 830, 545)
        if pno in (106, 116, 117, 118, 119):
            return fitz.Rect(440, 65, 810, 545)
        return fitz.Rect(440, 65, 810, 545)
    else:
        if pno == 17:
            return fitz.Rect(472, 197, 792, 390)
        if pno == 18:
            return fitz.Rect(474, 160, 795, 345)
        if pno == 23:
            return fitz.Rect(478, 105, 790, 235)
        if pno == 24:
            return fitz.Rect(472, 215, 795, 355)
        if pno == 99:
            return fitz.Rect(472, 185, 795, 355)
        if 134 <= pno <= 147:
            return fitz.Rect(470, 65, 820, 535)
        if 150 <= pno <= 166:
            return fitz.Rect(470, 170, 820, 440)
        return fitz.Rect(470, 55, 820, 550)


def is_blank(img: Image.Image) -> bool:
    rgb = img.convert('RGB')
    extrema = rgb.getextrema()
    return all(hi - lo < 6 for lo, hi in extrema[:3])


def extract_images():
    catalog = {'11': {}, 'futsal': {}}
    doc11 = fitz.open(PDF11)
    docf = fitz.open(PDFFUTSAL)
    for mode, doc in [('11', doc11), ('futsal', docf)]:
        for target, pages in DIAGRAM_PAGES[mode].items():
            items = []
            for pno in pages:
                page = doc[pno - 1]
                clip = crop_diagram(page, mode, pno)
                pix = page.get_pixmap(matrix=fitz.Matrix(2.2, 2.2), clip=clip, alpha=False)
                out_path = IMAGES / f'{mode}-p{pno:03d}.webp'
                tmp_path = IMAGES / f'{mode}-p{pno:03d}.png'
                pix.save(str(tmp_path))
                img = Image.open(tmp_path)
                if is_blank(img):
                    tmp_path.unlink(missing_ok=True)
                    continue
                img.save(out_path, 'WEBP', quality=86, method=6)
                tmp_path.unlink(missing_ok=True)
                items.append({
                    'src': f'/book/{out_path.name}',
                    'page': pno,
                    'caption': DIAGRAM_LABELS[mode].get(pno, f'原书第 {pno} 页插图'),
                    'width': img.width,
                    'height': img.height,
                })
            catalog[mode][str(target)] = items
    return catalog


def main():
    doc11 = fitz.open(PDF11)
    docf = fitz.open(PDFFUTSAL)
    data = {'11': {}, 'futsal': {}}
    for mode, doc in [('11', doc11), ('futsal', docf)]:
        for chapter in range(1, 18):
            data[mode][str(chapter)] = {
                'slug': SLUGS[mode][chapter - 1],
                'title': doc[0].get_text('text')[:0] or '',
                'pages': list(RANGES[mode][chapter]),
                'sections': extract_chapter(doc, mode, chapter),
            }
        for key in RANGES[mode]:
            if isinstance(key, str):
                data[mode][key] = {'pages': list(RANGES[mode][key])}
    data['images'] = extract_images()
    (OUT / 'book-content.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    for mode in ['11', 'futsal']:
        for chapter in range(1, 18):
            entry = data[mode][str(chapter)]
            total = sum(len(''.join(sec['paragraphs'])) for sec in entry['sections'])
            print(f'{mode} ch{chapter:02d} sections={len(entry["sections"]):2d} chars={total:5d}')
    print('images:', {mode: sum(len(v) for v in cat.items()) for mode, cat in data['images'].items()})


if __name__ == '__main__':
    main()

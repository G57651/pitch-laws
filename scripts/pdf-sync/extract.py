#!/usr/bin/env python3
import json
import io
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

BOOK_BOTTOM = 548
FIG_BOTTOM = 578
FOOTER_TOP = 552

PALE_YELLOW = (0.96, 0.97, 0.84)
INNER_COLOR = (0.27, 0.44, 0.51)
PALE_BLUE = (0.74, 0.89, 0.98)
PITCH_BLUE = (0.0, 0.48, 0.76)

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
    },
    'futsal': {
        1: [17, 18, 23, 24], 8: [64], 12: [86], 13: [95, 99],
    },
}

# Figures that continue across a facing-page spread: each book page is cropped
# separately and the site pairs the parts side by side.
SPREAD_PARTS = {
    # page -> [(side, bottom limit or None), ...]
    '11': {
        40: [('right', None)],
        41: [('left', None), ('right', 305)],
        45: [('left', None), ('right', None)],
        46: [('left', None), ('right', None)],
    },
    'futsal': {
        140: [('left', None), ('right', None)],
        141: [('left', None), ('right', None)],
        142: [('left', None), ('right', None)],
        143: [('left', None), ('right', None)],
        144: [('left', None), ('right', None)],
        145: [('left', None), ('right', None)],
    },
}

FIGURES = {
    '11': [108, 109, 110, 111, 116, 117, 118, 119],
    'futsal': {
        'signals': [134, 135, 136, 137, 138, 139, 140, 141, 142, 143, 144, 145, 146, 147],
        'positioning': list(range(150, 167)),
    },
}

DIAGRAM_LABELS = {
    '11': {
        24: '十一人制比赛场地标线与尺寸示意图',
        26: '球门尺寸与门柱位置示意图',
        28: '比赛用球规格与材质示意图',
        40: '裁判员标准手势：间接任意球、直接任意球、界外球、点球、有利',
        41: '裁判员标准手势：角球、球门球、红黄牌、查看与回看、五秒倒计时',
        45: '助理裁判员标准旗示：替换队员、界外球、任意球、角球、球门球',
        46: '附加助理裁判员信号与助理裁判员越位旗示',
        59: '手球判罚示意图',
        106: '选位、移动与团队配合示意图',
        107: '助理裁判员与附加助理裁判员选位示意图',
        108: '裁判员与附加助理裁判员选位（一）',
        109: '掷球门球选位',
        110: '开球选位',
        111: '罚球点球选位',
        116: '越位判罚图示（一）',
        117: '越位判罚图示（二）',
        118: '越位判罚图示（三）',
        119: '越位判罚图示（四）',
    },
    'futsal': {
        17: '五人制场地标线示意图',
        18: '五人制场地尺寸与测量示意图',
        23: '五人制球门尺寸示意图',
        24: '球门移动与进球判定示意图',
        64: '坠球位置示意图',
        86: '球门有人防守与无人防守示意图',
        95: '任意球站位示意图',
        99: '第6次累计犯规起的直接任意球（DFKSAF）示意图',
        134: '裁判员与其他比赛官员信号（一）',
        135: '踢界外球与角球信号',
        136: '四秒计时信号',
        137: '累计犯规与暂停信号',
        138: '累计犯规后有利信号',
        139: '累计犯规信号',
        140: '队员号码信号：1–6',
        141: '队员号码信号：7–12',
        142: '队员号码信号：13–17',
        143: '队员号码信号：18–30',
        144: '队员号码信号：31–84',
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
    if mode == '11':
        if pno == 24:
            return fitz.Rect(25, 60, 370, 480)
        if pno == 26:
            return fitz.Rect(435, 55, 835, 548)
        if pno in SPREAD_PARTS['11']:
            side, limit = SPREAD_PARTS['11'][pno][0]
            return crop_spread_page(page, side, limit, mode)
        if pno == 59:
            return fitz.Rect(440, 60, 835, 548)
        if 108 <= pno <= 111 or 116 <= pno <= 119:
            return diagram_block(page, PALE_YELLOW, inner=False)
        return fitz.Rect(440, 60, 825, 545)
    else:
        if pno == 18:
            return fitz.Rect(470, 180, 798, 360)
        if pno == 23:
            return fitz.Rect(472, 100, 798, 410)
        if pno == 24:
            return fitz.Rect(470, 125, 795, 385)
        if pno == 64:
            return fitz.Rect(480, 384, 780, 498)
        if pno == 86:
            clip = fitz.Rect(470, 96, 722, 545)
            bounds = _content_bounds(page, 520, FOOTER_TOP, 470, 770)
            if bounds:
                clip = fitz.Rect(clip.x0, clip.y0, max(clip.x1, min(bounds[2] + 4, 770)), min(bounds[3] + 4, FOOTER_TOP))
            return clip
        if pno == 95:
            return fitz.Rect(504, 121, 764, 227)
        if pno == 99:
            return fitz.Rect(522, 380, 650, 504)
        if pno in SPREAD_PARTS['futsal']:
            side, limit = SPREAD_PARTS['futsal'][pno][0]
            return crop_spread_page(page, side, limit, mode)
        if 134 <= pno <= 147:
            return fitz.Rect(462, 60, 798, 590)
        if 150 <= pno <= 166:
            clip = diagram_block(page, PALE_BLUE, inner=False, x1=805)
            right = clip.x1
            for rect in _text_rects(page, clip.y0, min(clip.y1 + 10, FOOTER_TOP), 760, 805):
                if rect.x1 < 805:
                    right = max(right, rect.x1 + 3)
            return fitz.Rect(clip.x0, clip.y0, min(right, 805), clip.y1)
        return fitz.Rect(465, 60, 795, 540)


def _is_fill(fill, target, tol=0.02):
    return bool(fill) and all(abs(fill[i] - target[i]) < tol for i in range(3))


def _diagram_boxes(page, color):
    boxes = []
    for drawing in page.get_drawings():
        rect = drawing['rect']
        fill = drawing.get('fill')
        if not _is_fill(fill, color):
            continue
        if rect.width < 100 or rect.height < 70 or rect.width > 360:
            continue
        if rect.x1 <= 420:
            continue
        boxes.append(fitz.Rect(rect))
    return boxes


def _text_rects(page, top, bottom, x0=440, x1=815):
    rects = []
    for block in page.get_text('dict')['blocks']:
        if block.get('type') != 0:
            continue
        for line in block['lines']:
            if not ''.join(span['text'] for span in line['spans']).strip():
                continue
            rect = fitz.Rect(line['bbox'])
            if rect.y0 > FOOTER_TOP:
                continue
            if rect.y1 <= top or rect.y0 >= bottom or rect.x1 <= x0 or rect.x0 >= x1:
                continue
            rects.append(rect)
    return rects


def _content_bounds(page, top, bottom, x0, x1):
    """Union of glyph runs (text, images, vector fills/strokes) in a vertical band."""
    found = [fitz.Rect(r) for r in _text_rects(page, top, bottom, x0, x1)]
    data = page.get_text('rawdict')
    for block in data['blocks']:
        if block.get('type') != 0:
            continue
        for line in block['lines']:
            for span in line['spans']:
                for char in span['chars']:
                    if not char['c'].strip():
                        continue
                    rect = fitz.Rect(char['bbox'])
                    if rect.y0 > FOOTER_TOP:
                        continue
                    if rect.y1 > top and rect.y0 < bottom and rect.x0 > x0 and rect.x1 < x1:
                        found.append(rect)
    for image in page.get_image_info():
        rect = fitz.Rect(image['bbox'])
        if rect.y1 > top and rect.y0 < bottom and rect.x0 > x0 and rect.x1 < x1:
            found.append(rect)
    for drawing in page.get_drawings():
        rect = fitz.Rect(drawing['rect'])
        if rect.width > 400 or rect.height > 400:
            continue
        if rect.y1 > top and rect.y0 < bottom and rect.x0 > x0 and rect.x1 < x1:
            found.append(rect)
    if not found:
        return None
    return (
        min(r.x0 for r in found),
        min(r.y0 for r in found),
        max(r.x1 for r in found),
        max(r.y1 for r in found),
    )


SECTION_HEADING_RE = re.compile(r'^\d{1,2}[A-Z]?\s*[.、]\s*\S')


def _section_heading(page, diagram_top, gap=34):
    """A numbered section title that sits directly above the figure and belongs to it."""
    best = None
    for block in page.get_text('dict')['blocks']:
        if block.get('type') != 0:
            continue
        for line in block['lines']:
            text = ''.join(span['text'] for span in line['spans']).strip()
            rect = fitz.Rect(line['bbox'])
            if not (diagram_top - gap <= rect.y0 <= diagram_top + 4 and 460 < rect.x0 < 800):
                continue
            if not SECTION_HEADING_RE.match(text) or len(text) > 60:
                continue
            span = line['spans'][0]
            heading_like = span['font'].startswith('Roag') or span['color'] == 0x91D3
            if not heading_like:
                continue
            if best is None or rect.y0 < best:
                best = rect.y0
    if best is None:
        return None
    return max(0, best - 4)


def _content_bounds_band(page, top, bottom, x0, x1, max_size=None):
    """Like _content_bounds but only for glyphs up to max_size (to keep body prose out)."""
    if max_size is None:
        return _content_bounds(page, top, bottom, x0, x1)
    found = []
    for block in page.get_text('rawdict')['blocks']:
        if block.get('type') != 0:
            continue
        for line in block['lines']:
            for span in line['spans']:
                if span['size'] > max_size:
                    continue
                for char in span['chars']:
                    if not char['c'].strip():
                        continue
                    rect = fitz.Rect(char['bbox'])
                    if rect.y0 > FOOTER_TOP:
                        continue
                    if rect.y1 > top and rect.y0 < bottom and rect.x0 > x0 and rect.x1 < x1:
                        found.append(rect)
    for image in page.get_image_info():
        rect = fitz.Rect(image['bbox'])
        if rect.y1 > top and rect.y0 < bottom and rect.x0 > x0 and rect.x1 < x1:
            found.append(rect)
    if not found:
        return None
    return (
        min(r.x0 for r in found),
        min(r.y0 for r in found),
        max(r.x1 for r in found),
        max(r.y1 for r in found),
    )


def diagram_block(page, color, inner=False, lead=2, pad=7, x0=468, x1=800, inner_color=INNER_COLOR):
    """Crop a diagram together with its own labels and legend, but not surrounding prose."""
    page_w, page_h = page.rect.width, page.rect.height
    boxes = [b for b in _diagram_boxes(page, color) if x0 <= b.x0 <= x1]
    if not boxes:
        return fitz.Rect(440, 60, 815, BOOK_BOTTOM)
    x0 = min(b.x0 for b in boxes)
    x1 = max(b.x1 for b in boxes)
    y0 = min(b.y0 for b in boxes)
    y1 = max(b.y1 for b in boxes)
    if inner:
        inner_boxes = [b for b in _diagram_boxes(page, inner_color) if b.x0 >= x0 - 2 and b.x1 <= x1 + 2]
        if inner_boxes:
            x0 = min(x0, min(b.x0 for b in inner_boxes) - 4)
            x1 = max(x1, max(b.x1 for b in inner_boxes) + 4)
    top = y0 - lead
    heading = _section_heading(page, y0)
    if heading is not None:
        top = heading
    bands = []
    for lower, upper in zip(boxes, boxes[1:]):
        bands.append((lower.y1 + pad, upper.y0 - pad))
    bands.append((y1 + pad, min(page_h, FIG_BOTTOM)))
    bottom = y1 + pad
    for band_top, band_bottom in bands:
        bounds = _content_bounds_band(page, band_top, band_bottom, x0 - 2, x1 + 2, max_size=6.4)
        if bounds and bounds[3] > bottom:
            bottom = bounds[3] + pad
    return fitz.Rect(
        max(0, x0),
        max(0, top),
        min(page_w, x1),
        min(page_h, bottom),
    )


def signal_bottom(page):
    page_h = page.rect.height
    low = 0.0
    for drawing in page.get_drawings():
        rect = fitz.Rect(drawing['rect'])
        if rect.width > 400 or rect.height > 400:
            continue
        if rect.x0 > 462 and rect.x1 < 800 and rect.y1 > 520:
            low = max(low, rect.y1)
    for rect in _text_rects(page, 520, page_h, 462, 800):
        if rect.y1 > 585:
            continue
        low = max(low, rect.y1)
    return min(page_h, low + 12) if low else BOOK_BOTTOM


SPREAD_SIDES = {
    '11': {'left': (46.0, 440.0), 'right': (440.0, 800.0)},
    'futsal': {'left': (52.0, 392.0), 'right': (445.0, 812.0)},
}


def _side_bar(rect, side):
    """The blue page-edge bar printed on the outer edge of the futsal book."""
    if side == 'left':
        return rect.x1 < 60 and rect.width < 55
    return rect.x0 > 785 and rect.width < 60


def _header_art(rect):
    """IFAB logo printed in the top-right corner of the 11-a-side book pages."""
    return rect.x0 > 640 and rect.y0 < 200


def mask_header_logo(img: Image.Image, clip, zoom: float) -> Image.Image:
    """Paint the IFAB logo box in the top-right corner white."""
    from PIL import ImageDraw

    left = (678 - clip.x0) * zoom
    top = (0 - clip.y0) * zoom
    right = img.width
    bottom = (95 - clip.y0) * zoom
    ImageDraw.Draw(img).rectangle(
        [left, top, right, bottom], fill=(255, 255, 255)
    )
    return img


def crop_spread_page(page, side, limit=None, mode='11'):
    """Crop one book page of a figure that runs across a facing-page spread."""
    x0, x1 = SPREAD_SIDES[mode][side]
    top, bottom = page.rect.height, 0.0
    page_bottom = min(page.rect.height, limit) if limit else page.rect.height
    footer = FOOTER_TOP if mode == 'futsal' else 556
    found = False
    for block in page.get_text('rawdict')['blocks']:
        if block.get('type') != 0:
            continue
        for line in block['lines']:
            for span in line['spans']:
                for char in span['chars']:
                    if not char['c'].strip():
                        continue
                    rect = fitz.Rect(char['bbox'])
                    if rect.y0 > min(footer, page_bottom) or (rect.y1 < 26 and span['size'] < 8):
                        continue
                    if mode == 'futsal' and _side_bar(rect, side):
                        continue
                    if rect.x1 < x0 or rect.x0 > x1:
                        continue
                    if rect.y0 < 30 and rect.height < 12:
                        continue
                    top, bottom, found = min(top, rect.y0), max(bottom, rect.y1), True
    for drawing in page.get_drawings():
        rect = fitz.Rect(drawing['rect'])
        if rect.is_empty or rect.width > 400 or rect.height > 400 or (mode == '11' and rect.x1 <= 2):
            continue
        if rect.x1 < x0 or rect.x0 > x1 or rect.y0 > min(footer, page_bottom):
            continue
        if mode == 'futsal' and _side_bar(rect, side):
            continue
        top, bottom, found = min(top, rect.y0), max(bottom, rect.y1), True
    for image in page.get_image_info():
        rect = fitz.Rect(image['bbox'])
        if rect.x1 < x0 or rect.x0 > x1 or rect.y0 > min(footer, page_bottom):
            continue
        top, bottom, found = min(top, rect.y0), max(bottom, rect.y1), True
    if not found:
        return fitz.Rect(x0, 40, x1, page_bottom)
    return fitz.Rect(x0 + 2, max(20, top - 6), x1 - 2, min(bottom + 8, page_bottom))



def grow_around(page, clip, limit=26):
    """Expand a clip edge by edge while the neighbouring strip still belongs to the figure."""
    page_rect = page.rect
    clip = fitz.Rect(clip)
    for _ in range(limit):
        grown = False
        for side in ('top', 'bottom', 'left', 'right'):
            if side == 'top':
                strip = fitz.Rect(clip.x0, clip.y0 - 4, clip.x1, clip.y0)
                target = fitz.Rect(clip.x0, clip.y0 - 4, clip.x1, clip.y1)
            elif side == 'bottom':
                strip = fitz.Rect(clip.x0, clip.y1, clip.x1, clip.y1 + 4)
                target = fitz.Rect(clip.x0, clip.y0, clip.x1, clip.y1 + 4)
            elif side == 'left':
                strip = fitz.Rect(clip.x0 - 4, clip.y0, clip.x0, clip.y1)
                target = fitz.Rect(clip.x0 - 4, clip.y0, clip.x1, clip.y1)
            else:
                strip = fitz.Rect(clip.x1, clip.y0, clip.x1 + 4, clip.y1)
                target = fitz.Rect(clip.x0, clip.y0, clip.x1 + 4, clip.y1)
            strip = strip & page_rect
            if strip.is_empty:
                continue
            bounds = _content_bounds(page, strip.y0, strip.y1, strip.x0 - 0.5, strip.x1 + 0.5)
            if bounds and bounds[3] <= FOOTER_TOP:
                clip = target & page_rect
                grown = True
        if not grown or clip.height > limit * 6 or clip.width > limit * 8:
            break
    return clip


def is_blank(img: Image.Image) -> bool:
    rgb = img.convert('RGB')
    extrema = rgb.getextrema()
    return all(hi - lo < 6 for lo, hi in extrema[:3])


def trim_blue_frame(img: Image.Image, margin: int = 10) -> Image.Image:
    """Keep only the blue pitch artwork, skipping the red border the source PDF draws around it."""
    rgb = img.convert('RGB')
    width, height = rgb.size
    pixels = rgb.load()

    def is_blue(x: int, y: int) -> bool:
        r, g, b = pixels[x, y]
        return abs(r - 0) < 60 and abs(g - 123) < 60 and abs(b - 194) < 60

    rows = [sum(1 for x in range(0, width, 3) if is_blue(x, y)) for y in range(height)]
    cols = [sum(1 for y in range(0, height, 3) if is_blue(x, y)) for x in range(width)]
    row_hits = [y for y, n in enumerate(rows) if n > width / 3 * 0.5]
    col_hits = [x for x, n in enumerate(cols) if n > height / 3 * 0.25]
    if not row_hits or not col_hits:
        return rgb
    min_y, max_y = row_hits[0], row_hits[-1]
    min_x, max_x = col_hits[0], col_hits[-1]
    inset = 6
    box = (
        max(0, min_x + inset),
        max(0, min_y + inset),
        min(width, max_x - inset),
        min(height, max_y - inset),
    )
    return rgb.crop(box)


def extract_images():
    catalog = {
        '11': {},
        'futsal': {},
        'figures': {'11': [], 'futsal': {'signals': [], 'positioning': []}},
    }
    doc11 = fitz.open(PDF11)
    docf = fitz.open(PDFFUTSAL)
    for old in list(IMAGES.glob('*.webp')) + list(IMAGES.glob('*.png')):
        old.unlink(missing_ok=True)

    def render_item(doc, mode, pno, clip):
        page = doc[pno - 1]
        if mode == 'futsal' and pno == 17:
            for image_xref in page.get_images(full=True):
                info = doc.extract_image(image_xref[0])
                if info['width'] == 1300 and info['height'] == 769:
                    tmp_path = IMAGES / f'{mode}-p{pno:03d}.png'
                    out_path = IMAGES / f'{mode}-p{pno:03d}.webp'
                    tmp_path.write_bytes(info['image'])
                    img = trim_blue_frame(Image.open(tmp_path))
                    img.save(out_path, 'WEBP', quality=92, method=6)
                    tmp_path.unlink(missing_ok=True)
                    return {
                        'src': f'/book/{out_path.name}',
                        'page': pno,
                        'caption': DIAGRAM_LABELS[mode].get(pno, f'原书第 {pno} 页插图'),
                        'width': img.width,
                        'height': img.height,
                    }
        if clip is None:
            clip = crop_diagram(page, mode, pno)
        return render_region(page, mode, pno, clip, f'{mode}-p{pno:03d}')

    def render_region(page, mode, pno, clip, name):
        zoom = max(2.2, min(4.0, 1300 / max(clip.width, 1)))
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=clip, alpha=False)
        out_path = IMAGES / f'{name}.webp'
        tmp_path = IMAGES / f'{name}.png'
        pix.save(str(tmp_path))
        img = Image.open(tmp_path)
        if is_blank(img):
            tmp_path.unlink(missing_ok=True)
            return None
        img.save(out_path, 'WEBP', quality=86, method=6)
        tmp_path.unlink(missing_ok=True)
        return {
            'src': f'/book/{out_path.name}',
            'page': pno,
            'caption': DIAGRAM_LABELS[mode].get(pno, f'原书第 {pno} 页插图'),
            'width': img.width,
            'height': img.height,
        }

    def render_pair(doc, mode, pno, caption, name):
        """Render both book pages of a spread figure and stitch them side by side."""
        parts = SPREAD_PARTS[mode][pno]
        images = []
        for side, limit in parts:
            page = doc[pno - 1]
            clip = crop_spread_page(page, side, limit, mode)
            zoom = max(2.2, min(4.0, 1100 / max(clip.width, 1)))
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=clip, alpha=False)
            part = Image.open(io.BytesIO(pix.tobytes('png'))).convert('RGB')
            if mode == '11' and side == 'right':
                part = mask_header_logo(part, clip, zoom)
            images.append(part)
        gap = 24
        width = sum(img.width for img in images) + gap * (len(images) - 1)
        height = max(img.height for img in images)
        canvas = Image.new('RGB', (width, height), 'white')
        x = 0
        for img in images:
            canvas.paste(img, (x, 0))
            x += img.width + gap
        out_path = IMAGES / f'{name}.webp'
        canvas.save(out_path, 'WEBP', quality=88, method=6)
        return {
            'src': f'/book/{out_path.name}',
            'page': pno,
            'caption': caption,
            'width': canvas.width,
            'height': canvas.height,
        }

    def render_pair_item(doc, mode, pno):
        return render_pair(
            doc, mode, pno,
            DIAGRAM_LABELS[mode].get(pno, f'原书第 {pno} 页插图'),
            f'{mode}-p{pno:03d}',
        )

    for mode, doc in [('11', doc11), ('futsal', docf)]:
        for target, pages in DIAGRAM_PAGES[mode].items():
            items = []
            for pno in pages:
                if pno in SPREAD_PARTS[mode]:
                    item = render_pair_item(doc, mode, pno)
                else:
                    item = render_item(doc, mode, pno, None)
                if item:
                    items.append(item)
            catalog[mode][str(target)] = items

    for pno in FIGURES['11']:
        item = render_pair_item(doc11, '11', pno) if pno in SPREAD_PARTS['11'] else render_item(doc11, '11', pno, None)
        if item:
            catalog['figures']['11'].append(item)
    for group, pages in FIGURES['futsal'].items():
        for pno in pages:
            item = render_pair_item(docf, 'futsal', pno) if pno in SPREAD_PARTS['futsal'] else render_item(docf, 'futsal', pno, None)
            if item:
                catalog['figures']['futsal'][group].append(item)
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

import re, os, sys, random
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

BR = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../public/brand/')
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
os.makedirs(OUT + '/cetak', exist_ok=True)
GREEN, ORANGE, CREAM, INK = '#1F5C4B', '#D9532B', '#F6EFE3', '#2B1F1A'
FONT = TTFont('/usr/share/fonts/opentype/inter/InterDisplay-ExtraBold.otf')
GS = FONT.getGlyphSet(); CMAP = FONT.getBestCmap(); UPEM = FONT['head'].unitsPerEm
HM = FONT['hmtx']

def width(s, size, ls=0):
    return sum(HM[CMAP[ord(c)]][0] * size / UPEM + ls for c in s) - ls

def text(s, size, x, y, fill, anchor='start', ls=0):
    w = width(s, size, ls)
    cx = x - (w / 2 if anchor == 'middle' else w if anchor == 'end' else 0)
    sc = size / UPEM
    d = []
    for c in s:
        g = CMAP[ord(c)]
        pen = SVGPathPen(GS)
        GS[g].draw(TransformPen(pen, (sc, 0, 0, -sc, cx, y)))
        d.append(pen.getCommands())
        cx += HM[g][0] * sc + ls
    return f'<path d="{"".join(d)}" fill="{fill}"/>'

def logo(mode, w, x, y):
    f = open(BR + f'servana-horizontal-{mode}.svg').read()
    inner = re.search(r"viewBox='[^']*'>(.*)</svg>", f, re.S).group(1)
    return f'<g transform="translate({x},{y}) scale({w/171.3:.5f})">{inner}</g>'

def lambang(mode, s, x, y):
    f = open(BR + f'servana-lambang-{mode}.svg').read()
    inner = re.search(r"viewBox='[^']*'>(.*)</svg>", f, re.S).group(1)
    return f'<g transform="translate({x},{y}) scale({s/64:.5f})">{inner}</g>'

def kak(mode, s, x, y):
    f = open(BR + f'kak-servi-{mode}.svg').read()
    inner = re.search(r"viewBox='[^']*'>(.*)</svg>", f, re.S).group(1)
    return f'<g transform="translate({x},{y}) scale({s/64:.5f})">{inner}</g>'

def qr(x, y, size, fg, n=25):
    random.seed(7)
    m = size / n; d = []
    def fin(ox, oy):
        d.append(f'M{x+ox*m},{y+oy*m}h{7*m}v{7*m}h{-7*m}z M{x+(ox+1)*m},{y+(oy+1)*m}v{5*m}h{5*m}v{-5*m}z M{x+(ox+2)*m},{y+(oy+2)*m}h{3*m}v{3*m}h{-3*m}z')
    fin(0, 0); fin(n-7, 0); fin(0, n-7)
    c0, c1 = n/2 - 4.5, n/2 + 4.5
    for i in range(n):
        for j in range(n):
            if (i < 8 and j < 8) or (i >= n-8 and j < 8) or (i < 8 and j >= n-8): continue
            if c0 < i < c1 and c0 < j < c1: continue
            if random.random() < .5: d.append(f'M{x+i*m:.2f},{y+j*m:.2f}h{m:.2f}v{m:.2f}h{-m:.2f}z')
    return f'<path d="{" ".join(d)}" fill="{fg}" fill-rule="evenodd"/>'

# palette per mode: ink = main art colour on shirt
def P(mode):
    return dict(main=GREEN, sub=ORANGE, soft=INK, bg=CREAM) if mode == 'terang' else dict(main=CREAM, sub=ORANGE, soft=CREAM, bg=INK)

W, H = 280, 350   # main print area (mm)
CW = 100          # left chest print width

# ---- artwork per concept/side: returns (svg inner, w, h, kind)
def k1_depan(m):  # left chest
    c = P(m); return logo(m, 100, 0, 0) , 100, 24, 'dada-kiri'
def k1_belakang(m):
    c = P(m); s = []
    s.append(text('Duduk manis,', 44, 0, 90, c['main']))
    s.append(text('pesan', 44, 0, 140, c['main']))
    s.append(text('gampang', 44, 0, 190, c['main']))
    s.append(f'<circle cx="{width("gampang",44)+12:.1f}" cy="187" r="7" fill="{c["sub"]}"/>')
    s.append(f'<rect x="0" y="240" width="60" height="5" fill="{c["sub"]}"/>')
    s.append(logo(m, 120, 0, 300))
    return ''.join(s), W, H, 'utama'
def k2_depan(m):
    c = P(m); s = []
    q = 220; qx = (W-q)/2
    s.append(qr(qx, 0, q, c['main']))
    cs = 46; s.append(f'<rect x="{W/2-cs/2-3}" y="{q/2-cs/2-3}" width="{cs+6}" height="{cs+6}" rx="8" fill="{c["bg"]}"/>')
    s.append(lambang(m, cs, W/2-cs/2, q/2-cs/2))
    s.append(text('Duduk manis,', 26, W/2, 270, c['main'], 'middle'))
    s.append(text('pesan gampang.', 26, W/2, 303, c['sub'], 'middle'))
    s.append(logo(m, 90, W/2-45, 326))
    return ''.join(s), W, H, 'utama'
def k2_belakang(m):
    c = P(m); s = []
    s.append(text('TIM', 70, W/2, 120, c['sub'], 'middle', 6))
    s.append(text('SERVANA', 52, W/2, 185, c['main'], 'middle', 2))
    s.append(f'<rect x="{W/2-30}" y="205" width="60" height="5" fill="{c["sub"]}"/>')
    s.append(text('Duduk manis, pesan gampang.', 14.5, W/2, 245, c['main'], 'middle'))
    return ''.join(s), W, H, 'utama'
def k3_depan(m):
    c = P(m); s = []
    d = 150
    s.append(kak(m, d, W/2-d/2, 0))
    bw, bh, by = 250, 70, 170
    s.append(f'<rect x="{W/2-bw/2}" y="{by}" width="{bw}" height="{bh}" rx="22" fill="{c["main"]}"/>')
    s.append(f'<path d="M{W/2-14},{by} l14,-22 l14,22z" fill="{c["main"]}"/>')
    s.append(text('Mau pesan apa, Kak?', 21, W/2, by+43, c['bg'], 'middle'))
    s.append(text('Duduk manis,', 24, W/2, 285, c['main'], 'middle'))
    s.append(text('pesan gampang.', 24, W/2, 316, c['sub'], 'middle'))
    return ''.join(s), W, H, 'utama'
def k3_belakang(m):
    c = P(m); s = []
    s.append(logo(m, 150, W/2-75, 20))
    s.append(f'<rect x="{W/2-30}" y="75" width="60" height="5" fill="{c["sub"]}"/>')
    s.append(text('Duduk manis, pesan gampang.', 14.5, W/2, 112, c['main'], 'middle'))
    return ''.join(s), W, 130, 'utama'

CONC = [
 ('konsep-1-tipografi', 'Tipografi', k1_depan, k1_belakang),
 ('konsep-2-qr-meja', 'QR meja', k2_depan, k2_belakang),
 ('konsep-3-kak-servi', 'Kak Servi', k3_depan, k3_belakang),
]

SHIRT = 'M300 40 L190 70 L20 200 L100 300 L150 255 L150 800 L650 800 L650 255 L700 300 L780 200 L610 70 L500 40 Q400 120 300 40Z'
def mock(mode, side, art, aw, ah, kind, note):
    c = P(mode); shirt = c['bg']
    stroke = '#B9AE9E' if mode == 'terang' else '#5A4A42'
    if kind == 'dada-kiri': px, py, pw, ph = 450, 170, 100, 100
    elif side == 'depan': px, py, pw, ph = 260, 130, W, H
    else: px, py, pw, ph = 260, 110, aw, ah
    if kind == 'dada-kiri': ox, oy = px, py + (ph-aw*0+0)/2 - 12
    else: ox, oy = px, py
    lbl = ('Depan' if side == 'depan' else 'Belakang') + ' · kaos ' + mode + ' · ' + note
    t = lambda s, x, y, sz=14, f='#777': f'<text x="{x}" y="{y}" font-family="Inter,Arial,sans-serif" font-size="{sz}" fill="{f}">{s}</text>'
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="800mm" height="860mm" viewBox="0 0 800 860">'
      f'<rect width="800" height="860" fill="#ECE7E0"/>'
      f'<g id="mockup-bukan-untuk-cetak"><path d="{SHIRT}" fill="{shirt}" stroke="{stroke}" stroke-width="3"/>'
      f'<rect x="{px}" y="{py}" width="{pw}" height="{ph}" fill="none" stroke="#E0457B" stroke-width="2" stroke-dasharray="10 6"/>'
      + t(f'Area cetak {pw} × {ph} mm', px, py-8, 14, '#E0457B') + t(lbl, 20, 840, 15) + '</g>'
      f'<g id="artwork" transform="translate({ox},{oy})">{art}</g></svg>')

def artonly(art, aw, ah):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{aw}mm" height="{ah}mm" viewBox="0 0 {aw} {ah}">'
            f'<g id="artwork">{art}</g></svg>')

for slug, name, fd, fb in CONC:
    for mode in ('terang', 'gelap'):
        for side, fn in (('depan', fd), ('belakang', fb)):
            art, aw, ah, kind = fn(mode)
            note = name + (' (Kak Servi: nama menunggu cek DJKI)' if 'kak' in slug else '')
            fname = f'{slug}-{side}-{mode}.svg'
            open(f'{OUT}/{fname}', 'w').write(mock(mode, side, art, aw, ah, kind, note))
            open(f'{OUT}/cetak/{fname}', 'w').write(artonly(art, aw, ah))
print('ok')

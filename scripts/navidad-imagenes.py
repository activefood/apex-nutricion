"""Arma las fotos de los kits de Navidad (assets/navidad/*.webp) con las fotos de producto del sitio.
Las fotos de producto tienen fondo blanco: se pegan con "multiplicar" sobre un fondo arena para que el blanco desaparezca.
Uso: python3 scripts/navidad-imagenes.py   (necesita pillow)"""
import os, random
from PIL import Image, ImageChops, ImageDraw, ImageFilter

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
W = H = 1000
ARENA, TINTA, ROJO, BLANCO = (247, 245, 241), (20, 18, 15), (179, 38, 30), (255, 255, 255)


def abrir(ruta):
    """Devuelve la foto recortada y su máscara: el fondo blanco conectado con el borde queda afuera; el blanco del empaque queda adentro."""
    import numpy as np
    from scipy import ndimage
    im = Image.open(os.path.join(RAIZ, ruta)).convert('RGB')
    a = np.array(im)
    claro = (a >= 243).all(axis=2)
    etq, n = ndimage.label(claro)
    borde = set(np.unique(np.concatenate([etq[0], etq[-1], etq[:, 0], etq[:, -1]]))) - {0}
    fondo_ = np.isin(etq, list(borde))
    mask = Image.fromarray(((~fondo_) * 255).astype('uint8'), 'L')
    mask = mask.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(1.1))
    caja = mask.point(lambda v: 255 if v > 20 else 0).getbbox()
    return im.crop(caja), mask.crop(caja)


def pegar(lienzo, ruta, cx, cy, alto=None, ancho=None, giro=0):
    p, m = abrir(ruta)
    if alto: tam = (round(p.width * alto / p.height), alto)
    elif ancho: tam = (ancho, round(p.height * ancho / p.width))
    else: tam = p.size
    p, m = p.resize(tam, Image.LANCZOS), m.resize(tam, Image.LANCZOS)
    if giro:
        p = p.rotate(giro, resample=Image.BICUBIC, expand=True, fillcolor=BLANCO)
        m = m.rotate(giro, resample=Image.BICUBIC, expand=True, fillcolor=0)
    # sombra suave debajo del producto
    sombra = Image.new('L', m.size, 0); sombra.paste(m.point(lambda v: int(v * .22)), (0, 0)); sombra = sombra.filter(ImageFilter.GaussianBlur(8))
    x, y = round(cx - p.width / 2), round(cy - p.height / 2)
    negro = Image.new('RGB', m.size, TINTA)
    lienzo.paste(negro, (x + 7, y + 11), sombra)
    lienzo.paste(p, (x, y), m)


def fondo():
    im = Image.new('RGB', (W, H), ARENA)
    d = ImageDraw.Draw(im)
    rnd = random.Random(7)
    for _ in range(38):   # copos: puntos suaves
        x, y, r = rnd.randint(0, W), rnd.randint(0, H), rnd.choice([3, 4, 5, 7])
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 255, 255))
    return im.filter(ImageFilter.GaussianBlur(0.6))


def lazo(im, cx, cy, s=1.0):
    """Lazo rojo con borde de tinta (como las tarjetas de la tienda)."""
    d = ImageDraw.Draw(im)
    for sg in (-1, 1):
        d.polygon([(cx, cy), (cx + sg * 120 * s, cy - 70 * s), (cx + sg * 150 * s, cy + 10 * s), (cx + sg * 110 * s, cy + 80 * s)], fill=ROJO, outline=TINTA)
        d.line([(cx, cy), (cx + sg * 118 * s, cy - 2 * s)], fill=TINTA, width=3)
    d.polygon([(cx - 20 * s, cy + 10 * s), (cx - 70 * s, cy + 150 * s), (cx - 30 * s, cy + 130 * s), (cx - 5 * s, cy + 160 * s)], fill=ROJO, outline=TINTA)
    d.polygon([(cx + 20 * s, cy + 10 * s), (cx + 70 * s, cy + 150 * s), (cx + 30 * s, cy + 130 * s), (cx + 5 * s, cy + 160 * s)], fill=ROJO, outline=TINTA)
    d.ellipse([cx - 28 * s, cy - 28 * s, cx + 28 * s, cy + 28 * s], fill=ROJO, outline=TINTA, width=5)


def taza(im, cx, cy, s=1.0):
    """Taza navideña de regalo: roja con puntos blancos y vapor."""
    sombra = Image.new('RGBA', im.size, (0, 0, 0, 0))
    ds = ImageDraw.Draw(sombra)
    w, h = 190 * s, 200 * s
    ds.rounded_rectangle([cx - w / 2 + 14, cy - h / 2 + 18, cx + w / 2 + 14, cy + h / 2 + 18], radius=int(40 * s), fill=(20, 18, 15, 55))
    im.paste(Image.alpha_composite(im.convert('RGBA'), sombra).convert('RGB'))
    d = ImageDraw.Draw(im)
    d.arc([cx + w / 2 - 36 * s, cy - 55 * s, cx + w / 2 + 80 * s, cy + 55 * s], 270, 90, fill=TINTA, width=int(16 * s))
    d.rounded_rectangle([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], radius=int(38 * s), fill=ROJO, outline=TINTA, width=6)
    d.rectangle([cx - w / 2 + 3, cy - h / 2 + 46 * s, cx + w / 2 - 3, cy - h / 2 + 66 * s], fill=BLANCO)
    for fx, fy in [(-55, -5), (-10, 25), (38, -5), (-30, 62), (30, 58), (60, 30)]:
        r = 7 * s
        d.ellipse([cx + fx * s - r, cy + fy * s - r, cx + fx * s + r, cy + fy * s + r], fill=BLANCO)
    for k in (-35, 5):   # vapor
        d.line([(cx + k * s, cy - h / 2 - 8), (cx + (k + 10) * s, cy - h / 2 - 34 * s), (cx + (k - 6) * s, cy - h / 2 - 62 * s)], fill=(140, 136, 128), width=int(7 * s), joint='curve')


def guardar(im, nombre):
    sal = os.path.join(RAIZ, 'assets/navidad', nombre)
    os.makedirs(os.path.dirname(sal), exist_ok=True)
    im.save(sal, 'WEBP', quality=84, method=6)
    print(sal, os.path.getsize(sal) // 1024, 'KB')


# ---- Kit de 6 hidratantes Going: 2 sobres de cada sabor, apilados ----
im = fondo()
for fila, sab in enumerate(['uva', 'coco', 'pitaya']):
    for col in (0, 1):
        pegar(im, f'assets/going/hidratante-sobre-{sab}.png', 500 + (col * 2 - 1) * 150 + (fila - 1) * 10, 235 + fila * 265 + col * 24, ancho=420, giro=[-4, 3][col] + (fila - 1) * 2)
lazo(im, 880, 120, 0.85)
guardar(im, 'kit-hidratantes.webp')

# ---- Kit de 6 geles Going: abanico de 6 geles ----
im = fondo()
rutas = ['gel-guayaba', 'gel-granada', 'gel-fresa-banano', 'gel-cafe-colombia', 'gel-guayaba', 'gel-granada']
for i, r in enumerate(rutas):
    pegar(im, f'assets/going/{r}.png', 165 + i * 134, 520 + abs(i - 2.5) * 28, alto=560, giro=-20 + i * 8)
lazo(im, 500, 110, 0.9)
guardar(im, 'kit-geles.webp')

# ---- Kit navideño: 9 productos y la taza ----
im = fondo()
pegar(im, 'assets/going/gel-guayaba.png', 175, 400, alto=560, giro=-6)
for k, sab in enumerate(['uva', 'coco', 'pitaya']):
    pegar(im, f'assets/going/hidratante-sobre-{sab}.png', 520, 120 + k * 105, ancho=320, giro=-2 + k * 2)
pegar(im, 'assets/going/barra-chocolate-mani.png', 850, 130, ancho=300, giro=6)
pegar(im, 'assets/probar/barra-cookie-dough.png', 850, 290, ancho=300, giro=-5)
pegar(im, 'assets/skratch/hidratacion-fresa-limonada-sticks-2.png', 470, 590, alto=290, giro=3)
pegar(im, 'assets/saltstick/fastchews-packet-lemonlime.png', 700, 560, alto=250, giro=-6)
pegar(im, 'assets/saltstick/capsulas-electrolitos.png', 300, 840, alto=270, giro=3)
taza(im, 700, 830, 1.2)
lazo(im, 880, 440, 0.6)
guardar(im, 'kit-navideno.webp')
guardar(im.resize((1200, 1200), Image.LANCZOS), 'kit-navideno-og.webp')

"""Atelier export — server-side PDF / JPG / PNG rendering for SANAA.

Self-contained Vercel Python function (FastAPI `app`) at api/index.py.
Vercel only deploys a Python function in a Next.js project when the
file is a recognised entrypoint (api/index.py) reached by an explicit
vercel.json rewrite — a bare api/atelier/export.py is silently ignored
(the Next.js app answers 404 for /api/atelier/export/*). The rewrite
in vercel.json sends /api/atelier/export/* here; the FastAPI routes
below are declared at their full public paths, which is what the ASGI
app sees after the rewrite.

Adapted from the Atelier Kiggundu project (Python 3.12 + FastAPI +
Fabric.js), whose services this file vendors and adapts:

- app/services/documents.py   -> document validation (image sources
  extended to SANAA's R2 URLs)
- app/services/image_processing.py -> Pillow filters (unchanged)
- app/services/svg.py          -> dependency-free SVG rasterizer (unchanged)
- app/services/export_pdf.py   -> vector-first PDF renderer, with the
  fidelity gaps closed where the editor can produce them:
    * custom fonts: Manrope / DM Sans TTFs bundled in api/atelier/fonts
      and registered with ReportLab (Manrope has no italic — upright is
      used, documented below)
    * letterSpacing via pdf.setCharSpace, lineHeight, underline,
      italic mapped to Oblique variants
    * shadows: solid offset copy of the shape/text (ReportLab cannot
      blur — no fake blur is added, the offset copy is the shadow)
    * gradients: the editor cannot create gradient fills (only solid
      colour inputs), so nothing is lost here
- app/services/export_image.py -> high-resolution raster renderer, with
  the same bundled fonts, letter-spacing and solid shadows

Storage: NOTHING is written to local disk (Vercel's filesystem is
ephemeral). Images are fetched from R2 by public URL (server-side, so
no CORS is involved) and the rendered file is returned directly in
the response — never persisted.

Auth: the browser calls this same-origin with its cookies; the
`sanaa_session` JWT is verified here (HS256, SESSION_SECRET) exactly
like lib/auth.ts does, so only a signed-in SANAA user can export.
"""

import base64
import math
import os
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response

# ---------------------------------------------------------------- config

BASE_DIR = Path(__file__).resolve().parent
FONTS_DIR = BASE_DIR / "atelier" / "fonts"
R2_PUBLIC_URL = (os.environ.get("R2_PUBLIC_URL") or os.environ.get("NEXT_PUBLIC_R2_PUBLIC_URL") or "").rstrip("/")
SESSION_SECRET = os.environ.get("SESSION_SECRET") or ""
COOKIE_NAME = "sanaa_session"
MAX_IMAGE_BYTES = 100 * 1024 * 1024

# ---------------------------------------------------------------- auth


def verify_session(request: Request):
    """Return the user id from the sanaa_session JWT, or None."""
    token = request.cookies.get(COOKIE_NAME)
    if not token or not SESSION_SECRET:
        return None
    try:
        import jwt as pyjwt

        payload = pyjwt.decode(token, SESSION_SECRET, algorithms=["HS256"])
        user_id = payload.get("sub")
        return user_id if isinstance(user_id, str) and user_id else None
    except Exception:
        return None


# ---------------------------------------------------------------- validation
# Adapted from Atelier app/services/documents.py. The only change is the
# image-source rule: images must come from SANAA's R2 (same-origin
# /api/r2/ or /api/atelier/file/ serving URLs, or the raw R2 public
# URL) or be an inline data: URL (abstract compositions the editor
# generates locally).

UPLOAD_SOURCE = re.compile(
    r"^(?:/api/r2/uploads/[A-Za-z0-9_-]+/[a-f0-9-]{36}\.(?:jpe?g|png|webp|svg)"
    r"|/api/atelier/file/atelier/uploads/[A-Za-z0-9_-]+/[a-f0-9]{32}\.(?:jpe?g|png|webp|svg)"
    r"|https?://[^/]+/uploads/[A-Za-z0-9_-]+/[a-f0-9-]{36}\.(?:jpe?g|png|webp|svg))$",
    re.IGNORECASE,
)
DATA_SOURCE = re.compile(r"^data:image/(?:png|jpe?g|webp|svg\+xml);base64,", re.IGNORECASE)


def validate_document(document):
    pages = document.get("pages") or [document]
    if not isinstance(pages, list) or not 1 <= len(pages) <= 100:
        raise ValueError("Un projet doit contenir de 1 à 100 pages.")
    for page in pages:
        if not isinstance(page, dict):
            raise ValueError("Format de page invalide.")
        for dimension in ("width", "height"):
            try:
                value = float(page.get(dimension, 1080))
            except (TypeError, ValueError):
                raise ValueError("Dimensions de page invalides.")
            if not math.isfinite(value) or value < 1 or value > 6000:
                raise ValueError("Les dimensions doivent être comprises entre 1 et 6000 px.")
        for dimension in ("physicalWidthMm", "physicalHeightMm"):
            if dimension in page:
                try:
                    physical = float(page[dimension])
                except (TypeError, ValueError):
                    raise ValueError("Dimension physique invalide.")
                if not math.isfinite(physical) or not 1 <= physical <= 6000:
                    raise ValueError("Les dimensions physiques sont hors limite.")
        objects = page.get("objects", [])
        if not isinstance(objects, list) or len(objects) > 1000:
            raise ValueError("Chaque page accepte au maximum 1000 éléments.")
        for obj in objects:
            if not isinstance(obj, dict):
                raise ValueError("Élément de design invalide.")
            for key, default in (("left", 0), ("top", 0), ("width", 100), ("height", 100), ("scaleX", 1), ("scaleY", 1), ("angle", 0), ("opacity", 1)):
                try:
                    value = float(obj.get(key, default))
                except (TypeError, ValueError):
                    raise ValueError("Paramètre d’élément invalide.")
                if not math.isfinite(value) or abs(value) > 100000:
                    raise ValueError("Valeur de position ou de taille hors limite.")
                if key in ("scaleX", "scaleY") and (value == 0 or abs(value) > 100):
                    raise ValueError("Échelle d’élément invalide.")
                if key == "opacity" and not 0 <= value <= 1:
                    raise ValueError("L’opacité doit être comprise entre 0 et 100 %.")
            if "fontSize" in obj and (not math.isfinite(float(obj["fontSize"])) or not 1 <= float(obj["fontSize"]) <= 2000):
                raise ValueError("Taille de texte invalide.")
            for key in ("brightness", "contrast", "saturation"):
                if key in obj and not 0 <= float(obj[key]) <= 2:
                    raise ValueError("Réglage de filtre invalide.")
            if "text" in obj and (not isinstance(obj["text"], str) or len(obj["text"]) > 10000):
                raise ValueError("Le texte dépasse la longueur maximale.")
            if obj.get("src"):
                source = obj["src"]
                # Any image source is accepted (Nov 2026, Kabeya): the
                # export renders what it can fetch and a neutral
                # placeholder for the rest, never an error.
                if not isinstance(source, str) or len(source) > 20 * 1024 * 1024:
                    raise ValueError("Source d’image invalide.")
    return document

# ---------------------------------------------------------------- image processing
# Copied unchanged from Atelier app/services/image_processing.py.

from PIL import Image, ImageEnhance, ImageFilter, ImageOps  # noqa: E402

MAX_IMAGE_PIXELS = 80_000_000
ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP"}


def open_image(source):
    image = Image.open(source)
    if image.format not in ALLOWED_FORMATS:
        raise ValueError("Format d’image non pris en charge.")
    if image.width * image.height > MAX_IMAGE_PIXELS:
        raise ValueError("L’image contient trop de pixels.")
    image.load()
    return ImageOps.exif_transpose(image).convert("RGBA")


def apply_image_settings(image, settings):
    image = image.convert("RGBA")
    alpha = image.getchannel("A")
    image = image.convert("RGB")
    if settings.get("grayscale"):
        image = ImageOps.grayscale(image).convert("RGB")
    if settings.get("sepia"):
        gray = ImageOps.grayscale(image)
        image = ImageOps.colorize(gray, "#24180f", "#e7c99b").convert("RGB")
    image = ImageEnhance.Brightness(image).enhance(float(settings.get("brightness", 1)))
    image = ImageEnhance.Contrast(image).enhance(float(settings.get("contrast", 1)))
    image = ImageEnhance.Color(image).enhance(float(settings.get("saturation", 1)))
    image.putalpha(alpha)
    return image


def _crop_image(image, obj):
    """Découpe la fenêtre rognée d'une image.

    L'éditeur stocke le rognage en fractions de la source (cropL/T/R/B,
    0 à 1). Sans ces fractions, l'image n'a jamais été rognée dans
    l'éditeur : on retourne l'image entière. On n'utilise pas
    obj["width"]/obj["height"] comme dimensions source : l'éditeur
    fixe ces dimensions à l'affichage (360x280 à l'ajout), pas à la
    taille naturelle de la source, donc les utiliser ici coupait
    l'image à son coin supérieur gauche.
    """
    width, height = image.size
    crop_l = obj.get("cropL")
    if not isinstance(crop_l, (int, float)) or not isinstance(obj.get("cropT"), (int, float)):
        return image
    left = float(crop_l) * width
    top = float(obj.get("cropT", 0)) * height
    right = float(obj.get("cropR", 1)) * width
    bottom = float(obj.get("cropB", 1)) * height
    if left <= 0 and top <= 0 and right >= width and bottom >= height:
        return image
    left = max(0, min(width - 1, int(left)))
    top = max(0, min(height - 1, int(top)))
    right = max(left + 1, min(width, int(right)))
    bottom = max(top + 1, min(height, int(bottom)))
    return image.crop((left, top, right, bottom))


def decode_data_url(value):
    if not value:
        return None
    header, encoded = value.split(",", 1)
    if "base64" not in header:
        raise ValueError("Données image invalides.")
    return Image.open(BytesIO(base64.b64decode(encoded))).convert("RGBA")


# ---------------------------------------------------------------- SVG rasterizer
# Copied unchanged from Atelier app/services/svg.py (dependency-free,
# renders the common uploaded vector artwork).

from PIL import ImageColor, ImageDraw, ImageFont  # noqa: E402

TOKEN = re.compile(r"[A-Za-z]|[-+]?(?:\d*\.)?\d+(?:[eE][-+]?\d+)?")


def _number(value, default=0):
    match = re.match(r"\s*([-+]?(?:\d*\.)?\d+)", str(value or ""))
    return float(match.group(1)) if match else default


def _paint(value, fallback=None):
    if not value or value == "none":
        return fallback
    try:
        return ImageColor.getcolor(value, "RGBA")
    except ValueError:
        return fallback


def _styles(element, inherited):
    result = dict(inherited)
    for key in ("fill", "stroke", "stroke-width", "opacity", "fill-opacity", "stroke-opacity", "font-size"):
        if element.get(key) is not None:
            result[key] = element.get(key)
    for pair in element.get("style", "").split(";"):
        if ":" in pair:
            key, value = pair.split(":", 1)
            result[key.strip()] = value.strip()
    return result


def _matrix(transform):
    matrix = (1, 0, 0, 1, 0, 0)
    for command, raw in re.findall(r"([A-Za-z]+)\s*\(([^)]*)\)", transform or ""):
        values = [float(value) for value in re.findall(r"[-+]?(?:\d*\.)?\d+(?:[eE][-+]?\d+)?", raw)]
        if command == "translate":
            if not values:
                raise ValueError("Transformation SVG invalide.")
            current = (1, 0, 0, 1, values[0], values[1] if len(values) > 1 else 0)
        elif command == "scale":
            if not values:
                raise ValueError("Transformation SVG invalide.")
            current = (values[0], 0, 0, values[1] if len(values) > 1 else values[0], 0, 0)
        elif command == "rotate":
            if not values:
                raise ValueError("Transformation SVG invalide.")
            angle = math.radians(values[0])
            cosine, sine = math.cos(angle), math.sin(angle)
            current = (cosine, sine, -sine, cosine, 0, 0)
            if len(values) == 3:
                cx, cy = values[1], values[2]
                current = (cosine, sine, -sine, cosine, cx - cosine * cx + sine * cy, cy - sine * cx - cosine * cy)
        elif command == "matrix" and len(values) == 6:
            current = tuple(values)
        else:
            continue
        a, b, c, d, e, f = matrix
        g, h, i, j, k, l = current
        matrix = (a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f)
    return matrix


def _point(x, y, matrix, sx, sy):
    a, b, c, d, e, f = matrix
    return ((a * x + c * y + e) * sx, (b * x + d * y + f) * sy)


def _path_points(data, matrix, sx, sy):
    tokens = TOKEN.findall(data or "")
    points = []
    index = 0
    command = None
    x = y = start_x = start_y = 0.0
    while index < len(tokens):
        if tokens[index].isalpha():
            command = tokens[index]
            index += 1
            if command in "Zz":
                points.append(_point(start_x, start_y, matrix, sx, sy))
                x, y = start_x, start_y
                continue
        if not command:
            break
        relative = command.islower()
        op = command.upper()
        if op in ("M", "L"):
            if index + 1 >= len(tokens) or tokens[index].isalpha():
                break
            nx, ny = float(tokens[index]), float(tokens[index + 1])
            index += 2
            if relative:
                nx += x
                ny += y
            x, y = nx, ny
            if op == "M":
                start_x, start_y = x, y
                command = "l" if relative else "L"
            points.append(_point(x, y, matrix, sx, sy))
        elif op in ("H", "V"):
            if index >= len(tokens) or tokens[index].isalpha():
                break
            value = float(tokens[index])
            index += 1
            if op == "H":
                x = x + value if relative else value
            else:
                y = y + value if relative else value
            points.append(_point(x, y, matrix, sx, sy))
        elif op in ("C", "Q"):
            count = 6 if op == "C" else 4
            if index + count > len(tokens) or any(value.isalpha() for value in tokens[index:index + count]):
                break
            values = [float(value) for value in tokens[index:index + count]]
            index += count
            if relative:
                values = [value + (x if position % 2 == 0 else y) for position, value in enumerate(values)]
            ox, oy = x, y
            end_x, end_y = values[-2:]
            for step in range(1, 13):
                t = step / 12
                if op == "C":
                    px = (1 - t) ** 3 * ox + 3 * (1 - t) ** 2 * t * values[0] + 3 * (1 - t) * t * t * values[2] + t ** 3 * end_x
                    py = (1 - t) ** 3 * oy + 3 * (1 - t) ** 2 * t * values[1] + 3 * (1 - t) * t * t * values[3] + t ** 3 * end_y
                else:
                    px = (1 - t) ** 2 * ox + 2 * (1 - t) * t * values[0] + t * t * end_x
                    py = (1 - t) ** 2 * oy + 2 * (1 - t) * t * values[1] + t * t * end_y
                points.append(_point(px, py, matrix, sx, sy))
            x, y = end_x, end_y
        else:
            raise ValueError(f"Commande SVG non prise en charge : {command}")
    return points


def render_svg(content, output_size=None):
    try:
        root = ET.fromstring(content)
    except ET.ParseError as error:
        raise ValueError("Document SVG invalide.") from error
    if not root.tag.endswith("svg"):
        raise ValueError("Document SVG invalide.")
    viewbox = [float(value) for value in re.findall(r"[-+]?(?:\d*\.)?\d+(?:[eE][-+]?\d+)?", root.get("viewBox", ""))]
    source_width = viewbox[2] if len(viewbox) == 4 else _number(root.get("width"), 512)
    source_height = viewbox[3] if len(viewbox) == 4 else _number(root.get("height"), 512)
    origin_x, origin_y = (viewbox[:2] if len(viewbox) == 4 else (0, 0))
    if source_width <= 0 or source_height <= 0 or source_width * source_height > 100_000_000:
        raise ValueError("Dimensions SVG invalides.")
    if output_size:
        width, height = output_size
    else:
        width, height = int(source_width), int(source_height)
        if max(width, height) > 2048:
            factor = 2048 / max(width, height)
            width, height = max(1, int(width * factor)), max(1, int(height * factor))
    if width <= 0 or height <= 0 or width > 12000 or height > 12000 or width * height > 40_000_000:
        raise ValueError("Rendu SVG trop volumineux.")
    sx, sy = width / source_width, height / source_height
    image = Image.new("RGBA", (max(1, int(width)), max(1, int(height))), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image, "RGBA")
    initial = (1, 0, 0, 1, -origin_x, -origin_y)

    def visit(element, inherited, parent_matrix):
        tag = element.tag.rsplit("}", 1)[-1].lower()
        style = _styles(element, inherited)
        a, b, c, d, e, f = parent_matrix
        g, h, i, j, k, l = _matrix(element.get("transform"))
        matrix = (a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f)
        if tag in ("svg", "g", "defs", "title", "desc", "clippath"):
            if tag not in ("defs", "clippath"):
                for child in element:
                    visit(child, style, matrix)
            return
        fill = _paint(style.get("fill", "#000000"))
        stroke = _paint(style.get("stroke"))
        opacity = max(0, min(1, _number(style.get("opacity"), 1) * _number(style.get("fill-opacity"), 1)))
        stroke_opacity = max(0, min(1, _number(style.get("opacity"), 1) * _number(style.get("stroke-opacity"), 1)))
        if fill:
            fill = (*fill[:3], int(fill[3] * opacity))
        if stroke:
            stroke = (*stroke[:3], int(stroke[3] * stroke_opacity))
        line_width = max(1, int(_number(style.get("stroke-width"), 1) * (sx + sy) / 2))
        if tag in ("rect", "image"):
            x, y = _number(element.get("x")), _number(element.get("y"))
            w, h = _number(element.get("width")), _number(element.get("height"))
            p1, p2 = _point(x, y, matrix, sx, sy), _point(x + w, y + h, matrix, sx, sy)
            bounds = (min(p1[0], p2[0]), min(p1[1], p2[1]), max(p1[0], p2[0]), max(p1[1], p2[1]))
            radius = _number(element.get("rx")) * (sx + sy) / 2
            if radius:
                draw.rounded_rectangle(bounds, radius=radius, fill=fill, outline=stroke, width=line_width)
            else:
                draw.rectangle(bounds, fill=fill, outline=stroke, width=line_width)
        elif tag in ("circle", "ellipse"):
            cx, cy, rx = _number(element.get("cx")), _number(element.get("cy")), _number(element.get("r"))
            ry = _number(element.get("ry"), rx)
            p1, p2 = _point(cx - rx, cy - ry, matrix, sx, sy), _point(cx + rx, cy + ry, matrix, sx, sy)
            draw.ellipse((p1[0], p1[1], p2[0], p2[1]), fill=fill, outline=stroke, width=line_width)
        elif tag in ("polygon", "polyline"):
            values = [float(value) for value in re.findall(r"[-+]?(?:\d*\.)?\d+(?:[eE][-+]?\d+)?", element.get("points", ""))]
            points = [_point(values[i], values[i + 1], matrix, sx, sy) for i in range(0, len(values) - 1, 2)]
            if len(points) >= 2:
                if tag == "polygon" and fill:
                    draw.polygon(points, fill=fill)
                if stroke:
                    draw.line(points + ([points[0]] if tag == "polygon" else []), fill=stroke, width=line_width)
        elif tag == "line":
            p1 = _point(_number(element.get("x1")), _number(element.get("y1")), matrix, sx, sy)
            p2 = _point(_number(element.get("x2")), _number(element.get("y2")), matrix, sx, sy)
            if stroke:
                draw.line((p1, p2), fill=stroke, width=line_width)
        elif tag == "path":
            points = _path_points(element.get("d", ""), matrix, sx, sy)
            if len(points) >= 2:
                if fill:
                    draw.polygon(points, fill=fill)
                if stroke:
                    draw.line(points, fill=stroke, width=line_width)
        elif tag == "text":
            point = _point(_number(element.get("x")), _number(element.get("y")), matrix, sx, sy)
            font = ImageFont.load_default(size=max(1, int(_number(style.get("font-size"), 16) * sy)))
            draw.text(point, element.text or "", font=font, fill=fill)

    visit(root, {}, initial)
    return image


# ---------------------------------------------------------------- image resolver
# The editor stores images as same-origin serving URLs
# (/api/r2/uploads/<userId>/<uuid>.ext for artworks,
# /api/atelier/file/atelier/uploads/<userId>/<uuid>.ext for editor
# uploads), as absolute R2 public URLs, as absolute same-origin URLs,
# or as inline data: URLs (abstract compositions). Server-side
# there is no CORS, so serving URLs are resolved to their direct R2
# public URL when the base is configured and absolute URLs are
# fetched as-is. Nothing is read from local disk.


def resolve_image_url(src):
    """Map an editor image source to a URL fetch_image can download.

    Sources seen in the wild: inline data: URLs (handled by the caller),
    relative serving paths (/api/r2/..., /api/atelier/file/...), absolute
    R2 public URLs (https://pub-....r2.dev/uploads/...), absolute
    same-origin serving URLs (https://<site>/api/r2/...) and plain
    external https:// image URLs. Server-side there is no CORS, so an
    absolute URL is fetched as-is; a relative serving path is rewritten
    to its direct R2 public URL when the base is configured. Anything
    unrecognised returns None and the caller falls back silently, so a
    missing image never breaks an export.
    """
    if not src or not isinstance(src, str):
        return None
    if src.startswith("data:"):
        return None  # handled by the caller (decode / render_svg)
    if src.startswith("//"):
        src = "https:" + src
    for prefix in ("/api/r2/", "/api/atelier/file/"):
        idx = src.find(prefix)
        if idx == -1:
            continue
        key = src[idx + len(prefix):]
        if R2_PUBLIC_URL:
            return f"{R2_PUBLIC_URL}/{key}"
        # No R2 base configured: a relative path cannot be fetched, but
        # an absolute same-origin URL can be fetched directly.
        return src if src.startswith(("http://", "https://")) else None
    if src.startswith(("http://", "https://")):
        return src
    return None


def _fetch_image_bytes(src):
    """Return (raw bytes, content type) for an image source."""
    if src.startswith("data:"):
        header, encoded = src.split(",", 1)
        if "svg+xml" in src[:100]:
            return base64.b64decode(encoded), "image/svg+xml"
        if "base64" not in header:
            raise ValueError("Données image invalides.")
        return base64.b64decode(encoded), None
    url = resolve_image_url(src)
    if not url:
        raise OSError("Source d’image introuvable.")
    request = urllib.request.Request(url, headers={"User-Agent": "SANAA-atelier-export"})
    with urllib.request.urlopen(request, timeout=15) as response:
        content = response.read(MAX_IMAGE_BYTES + 1)
        content_type = response.headers.get("Content-Type")
    if len(content) > MAX_IMAGE_BYTES:
        raise ValueError("L’image dépasse la limite de 100 Mo.")
    return content, content_type


# Octets des images préchargées pour l'export en cours, par source.
# Un export avec beaucoup d'images ne doit plus télécharger chaque
# image à la suite : le total dépassait la durée max de la fonction
# et la connexion était coupée (« Failed to fetch » côté navigateur).
# Le cache est rempli une fois au début de chaque export, puis vidé
# au début du suivant ; les chemins de rendu retombent sur
# fetch_image (téléchargement direct) en cas d'absence du cache.
_image_cache = {}


def _image_from_cache(src):
    """Decode a prefetched image, or None if it was not prefetched."""
    cached = _image_cache.get(src)
    if cached is None:
        return None
    content, content_type = cached
    if src.lower().endswith(".svg") or "svg+xml" in (content_type or ""):
        return render_svg(content)
    return open_image(BytesIO(content))


def prefetch_images(project):
    """Download every unique image source of the project in parallel."""
    global _image_cache
    _image_cache = {}
    srcs = []
    pages = project.get("pages") or [project]
    for page in pages:
        for obj in page.get("objects", []):
            src = obj.get("src") or ""
            if src and src not in srcs:
                srcs.append(src)
    if not srcs:
        return

    def load(src):
        try:
            _image_cache[src] = _fetch_image_bytes(src)
        except Exception:
            pass

    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(load, srcs))


def fetch_image(src):
    """Return a Pillow image for an editor image object source."""
    if src.startswith("data:"):
        if "svg+xml" in src[:100]:
            return render_svg(base64.b64decode(src.split(",", 1)[1]))
        return decode_data_url(src)
    cached = _image_from_cache(src)
    if cached is not None:
        return cached
    content, content_type = _fetch_image_bytes(src)
    if src.lower().endswith(".svg") or "svg+xml" in (content_type or ""):
        return render_svg(content)
    return open_image(BytesIO(content))

# ---------------------------------------------------------------- fonts
# Bundled TTFs (api/atelier/fonts) so the export does not depend on system fonts
# — Vercel's runtime has no DejaVu/Arial. Manrope has no italic face
# (the family ships upright only), so italic Manrope falls back to the
# upright face; DM Sans has real italics.

from reportlab.lib.colors import HexColor  # noqa: E402
from reportlab.lib.utils import ImageReader  # noqa: E402
from reportlab.pdfbase import pdfmetrics  # noqa: E402
from reportlab.pdfbase.ttfonts import TTFont  # noqa: E402
from reportlab.pdfgen import canvas as pdf_canvas  # noqa: E402

_FONT_FILES = {
    ("Manrope", False, False): "Manrope-Regular.ttf",
    ("Manrope", True, False): "Manrope-Bold.ttf",
    ("Manrope", False, True): "Manrope-Regular.ttf",  # no italic face
    ("Manrope", True, True): "Manrope-Bold.ttf",  # no italic face
    ("DM Sans", False, False): "DMSans-Regular.ttf",
    ("DM Sans", True, False): "DMSans-Bold.ttf",
    ("DM Sans", False, True): "DMSans-Italic.ttf",
    ("DM Sans", True, True): "DMSans-BoldItalic.ttf",
    ("DejaVu Sans", False, False): "DejaVuSans.ttf",
    ("DejaVu Sans", True, False): "DejaVuSans-Bold.ttf",
    ("DejaVu Sans", False, True): "DejaVuSans.ttf",
    ("DejaVu Sans", True, True): "DejaVuSans-Bold.ttf",
}
# Editor font names -> bundled family (built-ins stay built-in).
_FONT_FAMILY_MAP = {
    "manrope": "Manrope",
    "dm sans": "DM Sans",
    "georgia": None,  # -> Times-Roman
    "arial": None,  # -> Helvetica
    "times new roman": None,  # -> Times-Roman
    "courier new": None,  # -> Courier
    "trebuchet ms": None,  # -> Helvetica
    "verdana": None,  # -> Helvetica
}

# ---------------------------------------------------------------- Google Fonts (export)
# Les 100 polices Google de l'éditeur (lib/atelier-fonts.ts) ne sont
# pas livrées avec la fonction : le TTF exact (famille + graisse +
# italique) est téléchargé depuis Google Fonts au moment de l'export
# et mis en cache dans /tmp (persistant entre les invocations chaudes
# de la fonction). La requête css2 est faite sans User-Agent moderne :
# Google renvoie alors des URL TTF (format('truetype')) ; un UA de
# navigateur moderne renverrait du woff2, inutilisable par ReportLab
# et Pillow. En cas d'échec (réseau, famille inconnue), repli vers
# une police proche selon le type : serif -> Times, sans -> Helvetica,
# monospace -> Courier, manuscrit/décoratif -> Helvetica.
# Table générée depuis lib/atelier-fonts.ts (script :
# ~/workspace/atelier-fonts-work/gen_py_meta.py) : (type, graisses, italique).

_GOOGLE_FONTS_CACHE = Path("/tmp/atelier-google-fonts")
_GOOGLE_FONT_TIMEOUT = 10
_GOOGLE_FONT_MAX_BYTES = 5 * 1024 * 1024
_google_font_file_cache = {}
_GOOGLE_FONT_META = {
    "playfair display": ("serif", [400, 700], True),
    "fraunces": ("serif", [400, 700], True),
    "cormorant garamond": ("serif", [400, 700], True),
    "lora": ("serif", [400, 700], True),
    "merriweather": ("serif", [400, 700], True),
    "libre baskerville": ("serif", [400, 700], True),
    "eb garamond": ("serif", [400, 700], True),
    "crimson pro": ("serif", [400, 700], True),
    "spectral": ("serif", [400, 700], True),
    "source serif 4": ("serif", [400, 700], True),
    "noto serif": ("serif", [400, 700], True),
    "pt serif": ("serif", [400, 700], True),
    "bitter": ("serif", [400, 700], True),
    "zilla slab": ("serif", [400, 700], True),
    "roboto slab": ("serif", [400, 700], False),
    "arvo": ("serif", [400, 700], True),
    "josefin slab": ("serif", [400, 700], True),
    "gloock": ("serif", [400], False),
    "italiana": ("serif", [400], False),
    "cormorant": ("serif", [400, 700], True),
    "inter": ("sans", [400, 700], True),
    "roboto": ("sans", [400, 700], True),
    "open sans": ("sans", [400, 700], True),
    "montserrat": ("sans", [400, 700], True),
    "poppins": ("sans", [400, 700], True),
    "raleway": ("sans", [400, 700], True),
    "nunito": ("sans", [400, 700], True),
    "lato": ("sans", [400, 700], True),
    "oswald": ("sans", [400, 700], False),
    "work sans": ("sans", [400, 700], True),
    "source sans 3": ("sans", [400, 700], True),
    "fira sans": ("sans", [400, 700], True),
    "pt sans": ("sans", [400, 700], True),
    "rubik": ("sans", [400, 700], True),
    "barlow": ("sans", [400, 700], True),
    "archivo": ("sans", [400, 700], True),
    "jost": ("sans", [400, 700], True),
    "quicksand": ("sans", [400, 700], False),
    "comfortaa": ("sans", [400, 700], False),
    "varela round": ("sans", [400], False),
    "karla": ("sans", [400, 700], True),
    "heebo": ("sans", [400, 700], False),
    "cabin": ("sans", [400, 700], True),
    "dosis": ("sans", [400, 700], False),
    "exo 2": ("sans", [400, 700], True),
    "titillium web": ("sans", [400, 700], True),
    "ubuntu": ("sans", [400, 700], True),
    "noto sans": ("sans", [400, 700], True),
    "public sans": ("sans", [400, 700], True),
    "mulish": ("sans", [400, 700], True),
    "dancing script": ("handwriting", [400, 700], False),
    "pacifico": ("handwriting", [400], False),
    "caveat": ("handwriting", [400, 700], False),
    "satisfy": ("handwriting", [400], False),
    "great vibes": ("handwriting", [400], False),
    "allura": ("handwriting", [400], False),
    "sacramento": ("handwriting", [400], False),
    "shadows into light": ("handwriting", [400], False),
    "kalam": ("handwriting", [400, 700], False),
    "indie flower": ("handwriting", [400], False),
    "permanent marker": ("handwriting", [400], False),
    "homemade apple": ("handwriting", [400], False),
    "la belle aurore": ("handwriting", [400], False),
    "yellowtail": ("handwriting", [400], False),
    "lobster": ("handwriting", [400], False),
    "amatic sc": ("handwriting", [400, 700], False),
    "cookie": ("handwriting", [400], False),
    "alex brush": ("handwriting", [400], False),
    "parisienne": ("handwriting", [400], False),
    "pinyon script": ("handwriting", [400], False),
    "jetbrains mono": ("monospace", [400, 700], True),
    "roboto mono": ("monospace", [400, 700], True),
    "source code pro": ("monospace", [400, 700], True),
    "fira code": ("monospace", [400, 700], False),
    "space mono": ("monospace", [400, 700], True),
    "ibm plex mono": ("monospace", [400, 700], True),
    "ubuntu mono": ("monospace", [400, 700], True),
    "inconsolata": ("monospace", [400, 700], False),
    "pt mono": ("monospace", [400], True),
    "cutive mono": ("monospace", [400], False),
    "bebas neue": ("display", [400], False),
    "anton": ("display", [400], False),
    "abril fatface": ("display", [400], False),
    "cinzel": ("display", [400, 700], False),
    "righteous": ("display", [400], False),
    "fredoka": ("display", [400, 700], False),
    "bangers": ("display", [400], False),
    "alfa slab one": ("display", [400], False),
    "archivo black": ("display", [400], False),
    "bungee": ("display", [400], False),
    "monoton": ("display", [400], False),
    "orbitron": ("display", [400, 700], False),
    "audiowide": ("display", [400], False),
    "black ops one": ("display", [400], False),
    "changa": ("display", [400, 700], False),
    "lilita one": ("display", [400], False),
    "titan one": ("display", [400], False),
    "shrikhand": ("display", [400], False),
    "fascinate inline": ("display", [400], False),
    "zen dots": ("display", [400], False),
}


def _google_font_css_url(family, weights, italic):
    fam = family.replace(" ", "+")
    if italic:
        axes = ";".join(f"0,{w}" for w in weights) + ";" + ";".join(f"1,{w}" for w in weights)
        return f"https://fonts.googleapis.com/css2?family={fam}:ital,wght@{axes}&display=swap"
    return f"https://fonts.googleapis.com/css2?family={fam}:wght@{';'.join(str(w) for w in weights)}&display=swap"


def _is_valid_ttf(path):
    try:
        with open(path, "rb") as handle:
            return handle.read(4) in (b"\x00\x01\x00\x00", b"true")
    except OSError:
        return False


def _download_google_font(family, bold, italic):
    """Return the Path of the cached TTF for (family, bold, italic), or None."""
    key = (family or "").strip().lower()
    meta = _GOOGLE_FONT_META.get(key)
    if not meta:
        return None
    _type, weights, has_italic = meta
    want_italic = bool(italic) and has_italic
    want_weight = 700 if bold and 700 in weights else 400
    cache_key = (key, want_weight, want_italic)
    if cache_key in _google_font_file_cache:
        return _google_font_file_cache[cache_key]
    try:
        _GOOGLE_FONTS_CACHE.mkdir(parents=True, exist_ok=True)
    except OSError:
        return None
    safe = re.sub(r"[^A-Za-z0-9]+", "-", key).strip("-")
    path = _GOOGLE_FONTS_CACHE / f"{safe}-{want_weight}{'I' if want_italic else ''}.ttf"
    if path.is_file() and path.stat().st_size > 1000 and _is_valid_ttf(path):
        _google_font_file_cache[cache_key] = path
        return path
    try:
        css_url = _google_font_css_url(family, weights, has_italic)
        # Pas de User-Agent moderne : urllib envoie "Python-urllib" et
        # Google renvoie alors des URL TTF, pas du woff2.
        with urllib.request.urlopen(css_url, timeout=_GOOGLE_FONT_TIMEOUT) as response:
            css = response.read().decode("utf-8", "ignore")
        # La css2 renvoie un bloc @font-face par sous-ensemble unicode
        # (latin, latin-ext...) : on prend le bloc latin quand il existe.
        blocks = re.findall(r"/\*\s*([a-z-]+)\s*\*/\s*@font-face\s*{(.*?)}", css, re.S)
        if not blocks:
            blocks = [("latin", body) for body in re.findall(r"@font-face\s*{(.*?)}", css, re.S)]
        url = None
        for subset, body in blocks:
            style = re.search(r"font-style:\s*(\w+)", body)
            weight = re.search(r"font-weight:\s*(\d+)", body)
            if (style.group(1) if style else "normal") != ("italic" if want_italic else "normal"):
                continue
            w = int(weight.group(1)) if weight else 400
            if w != want_weight:
                continue
            match = re.search(r"url\((https://[^)]+\.ttf)\)", body)
            if not match:
                continue
            url = match.group(1)
            if subset == "latin":
                break
        if not url:
            return None
        with urllib.request.urlopen(url, timeout=_GOOGLE_FONT_TIMEOUT) as response:
            data = response.read(_GOOGLE_FONT_MAX_BYTES + 1)
        if len(data) > _GOOGLE_FONT_MAX_BYTES or data[:4] not in (b"\x00\x01\x00\x00", b"true"):
            return None
        path.write_bytes(data)
        _google_font_file_cache[cache_key] = path
        return path
    except Exception:
        return None


def _register_google_font(path, family, bold, italic):
    """Register a downloaded TTF with ReportLab; return the font name or None."""
    safe = re.sub(r"[^A-Za-z0-9]+", "", family)
    name = f"GF-{safe}{'-Bold' if bold else ''}{'-Italic' if italic else ''}"
    try:
        pdfmetrics.getFont(name)
        return name
    except KeyError:
        pass
    try:
        pdfmetrics.registerFont(TTFont(name, str(path)))
        return name
    except Exception:
        return None


def _fallback_pdf_font(family_key, bold, italic):
    """Police ReportLab proche quand le TTF Google ne peut pas être récupéré."""
    type_ = _GOOGLE_FONT_META.get(family_key, ("sans", [400], False))[0]
    base = {"serif": "Times", "monospace": "Courier"}.get(type_, "Helvetica")
    if base == "Times":
        return "Times-BoldItalic" if bold and italic else "Times-Bold" if bold else "Times-Italic" if italic else "Times-Roman"
    if base == "Courier":
        return "Courier-BoldOblique" if bold and italic else "Courier-Bold" if bold else "Courier-Oblique" if italic else "Courier"
    return "Helvetica-BoldOblique" if bold and italic else "Helvetica-Bold" if bold else "Helvetica-Oblique" if italic else "Helvetica"


def prefetch_fonts(project):
    """Download, in parallel, the Google Fonts TTFs used by the project."""
    wanted = set()
    for page in project.get("pages") or [project]:
        for obj in page.get("objects", []):
            if str(obj.get("type", "")).lower() not in ("i-text", "textbox", "text"):
                continue
            family = str(obj.get("fontFamily", "Manrope") or "Manrope")
            variants = {(family, bool(obj.get("bold") or obj.get("fontWeight") == "bold"), bool(obj.get("fontStyle") == "italic"))}
            # Styles par caractère (une phrase en gras, par exemple) :
            # leurs variantes doivent être téléchargées aussi. Les
            # styles peuvent être un dict ou une liste (voir
            # _style_at) : on parcourt les deux formes.
            styles = obj.get("styles") or {}
            line_styles_list = styles.values() if isinstance(styles, dict) else styles if isinstance(styles, (list, tuple)) else []
            for line_styles in line_styles_list:
                if not isinstance(line_styles, dict):
                    continue
                for style in line_styles.values():
                    if not isinstance(style, dict):
                        continue
                    style_family = str(style.get("fontFamily", family) or family)
                    variants.add((style_family, bool(style.get("fontWeight") == "bold" or style.get("fontWeight") in (700, "700")), bool(style.get("fontStyle") == "italic")))
            for variant_family, bold, italic in variants:
                if variant_family.strip().lower() in _GOOGLE_FONT_META:
                    wanted.add((variant_family, bold, italic))
    if not wanted:
        return
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(lambda args: _download_google_font(*args), wanted))

_FONTS_REGISTERED = False


def _register_fonts():
    global _FONTS_REGISTERED
    if _FONTS_REGISTERED:
        return
    _FONTS_REGISTERED = True
    for (family, bold, italic), filename in _FONT_FILES.items():
        path = FONTS_DIR / filename
        if not path.is_file():
            continue
        name = f"{family}{'-Bold' if bold else ''}{'-Italic' if italic and family != 'Manrope' else ''}"
        # Manrope italic falls back to the upright file: keep the same
        # registered name as the upright face so ReportLab finds it.
        if family == "Manrope" and italic:
            name = f"Manrope{'-Bold' if bold else ''}"
        try:
            pdfmetrics.registerFont(TTFont(name, str(path)))
        except Exception:
            pass
    try:
        pdfmetrics.registerFontFamily("Manrope", normal="Manrope", bold="Manrope-Bold", italic="Manrope", boldItalic="Manrope-Bold")
        pdfmetrics.registerFontFamily("DM Sans", normal="DM Sans", bold="DM Sans-Bold", italic="DM Sans-Italic", boldItalic="DM Sans-BoldItalic")
    except Exception:
        pass


def resolve_pdf_font(obj):
    """Map an editor text object to a ReportLab font name."""
    _register_fonts()
    family_raw = str(obj.get("fontFamily", "Manrope") or "Manrope")
    key = family_raw.strip().lower()
    bold = bool(obj.get("bold") or obj.get("fontWeight") == "bold")
    italic = bool(obj.get("fontStyle") == "italic")
    if key not in _FONT_FAMILY_MAP:
        # Police Google (hors polices livrées) : TTF téléchargé et mis
        # en cache, sinon repli vers une police proche (voir ci-dessus).
        meta = _GOOGLE_FONT_META.get(key)
        path = _download_google_font(family_raw, bold, italic)
        if path is not None:
            effective_italic = bool(italic) and bool(meta and meta[2])
            name = _register_google_font(path, family_raw, bold, effective_italic)
            if name:
                return name
        return _fallback_pdf_font(key, bold, italic)
    family = _FONT_FAMILY_MAP[key]
    if family is None:
        base = {"georgia": "Times-Roman", "arial": "Helvetica", "times new roman": "Times-Roman", "courier new": "Courier", "trebuchet ms": "Helvetica", "verdana": "Helvetica"}.get(family_raw.strip().lower(), "Helvetica")
        if base == "Times-Roman":
            return "Times-BoldItalic" if bold and italic else "Times-Bold" if bold else "Times-Italic" if italic else "Times-Roman"
        if base == "Courier":
            return "Courier-BoldOblique" if bold and italic else "Courier-Bold" if bold else "Courier-Oblique" if italic else "Courier"
        return "Helvetica-BoldOblique" if bold and italic else "Helvetica-Bold" if bold else "Helvetica-Oblique" if italic else "Helvetica"
    name = f"{family}{'-Bold' if bold else ''}{'-Italic' if italic and family != 'Manrope' else ''}"
    try:
        pdfmetrics.getFont(name)
        return name
    except KeyError:
        return "Helvetica-Bold" if bold else "Helvetica"


def _shadow(obj):
    """Fabric shadow dict, or None. {color, blur, offsetX, offsetY}."""
    shadow = obj.get("shadow")
    if isinstance(shadow, dict) and (shadow.get("offsetX") or shadow.get("offsetY")):
        return shadow
    return None


# ---------------------------------------------------------------- PDF export
# Adapted from Atelier app/services/export_pdf.py. Text and shapes stay
# vectors; photos are embedded rasters. Additions: bundled fonts,
# letterSpacing, lineHeight, underline, italic, and a solid offset
# shadow (ReportLab cannot blur — the shadow is drawn as a solid copy
# offset by (offsetX, -offsetY), never as a screenshot).


def _style_at(mapping, key):
    """Read one Fabric styles entry, tolerating both shapes found in
    real designs: a dict keyed by line/char index (string keys once
    serialised to JSON) or a list (positional). Anything else reads
    as no style, never an error."""
    if isinstance(mapping, dict):
        value = mapping.get(key)
        if value is None:
            value = mapping.get(str(key))
        return value if isinstance(value, dict) else {}
    if isinstance(mapping, (list, tuple)):
        if isinstance(key, int) and 0 <= key < len(mapping):
            value = mapping[key]
            return value if isinstance(value, dict) else {}
        return {}
    return {}


def _char_styles(obj):
    """Per-character styles from Fabric's `styles` dict, merged over the
    object defaults. Returns a list (one per text line) of lists (one
    per character) of (char, style) pairs, with fontWeight, fontStyle,
    underline, fill, fontFamily and fontSize. Fabric stores styles as
    {line: {char: style}} with string keys once serialised to JSON,
    but real designs also carry styles as a list (an empty array, or
    one entry per line) : both shapes are read, anything else is
    treated as no per-character style."""
    base = {
        "fontWeight": obj.get("fontWeight", "normal"),
        "fontStyle": obj.get("fontStyle", "normal"),
        "underline": bool(obj.get("underline")),
        "fill": obj.get("fill", "#000000"),
        "fontFamily": obj.get("fontFamily", "Manrope"),
        "fontSize": obj.get("fontSize", 32),
    }
    styles = obj.get("styles") or {}
    lines = str(obj.get("text", "")).splitlines() or [""]
    out = []
    for li, line in enumerate(lines):
        line_styles = _style_at(styles, li)
        chars = []
        for ci, ch in enumerate(line):
            style = dict(base)
            override = _style_at(line_styles, ci)
            for key in ("fontWeight", "fontStyle", "underline", "fill", "fontFamily", "fontSize"):
                if override.get(key) is not None:
                    style[key] = override[key]
            # Fabric accepte 700/400 comme graisses : on normalise.
            weight = style.get("fontWeight")
            if weight in (700, "700"):
                style["fontWeight"] = "bold"
            elif weight in (400, "400"):
                style["fontWeight"] = "normal"
            chars.append((ch, style))
        out.append(chars)
    return out


def _style_key(style):
    return (style.get("fontWeight"), style.get("fontStyle"), style.get("underline"), style.get("fill"), style.get("fontFamily"), style.get("fontSize"))


def _merge_runs(chars):
    """Merge consecutive (char, style) pairs with equal style into
    (text, style) runs."""
    runs = []
    for ch, style in chars:
        if runs and _style_key(runs[-1][1]) == _style_key(style):
            runs[-1][0] += ch
        else:
            runs.append([ch, dict(style)])
    return [(text, style) for text, style in runs]


def _wrap_styled_chars(chars, width_of, max_width):
    """Wrap one paragraph (a list of (char, style) pairs) to max_width,
    like a Fabric Textbox. width_of(seq) measures a list of
    (char, style) pairs. Returns lines; each line is a list of
    (text, style) runs."""
    # Tokenize into words (maximal non-space runs) and single spaces.
    atoms = []
    current = []
    for ch, style in chars:
        if ch == " ":
            if current:
                atoms.append(current)
                current = []
            atoms.append([(ch, style)])
        else:
            current.append((ch, style))
    if current:
        atoms.append(current)
    # Break words that are too long on their own, character by character.
    words = []
    for atom in atoms:
        if len(atom) == 1 and atom[0][0] == " ":
            words.append(atom)
        elif width_of(atom) > max_width:
            part = []
            for item in atom:
                if part and width_of(part + [item]) > max_width:
                    words.append(part)
                    part = [item]
                else:
                    part.append(item)
            if part:
                words.append(part)
        else:
            words.append(atom)
    lines, current_line = [], []
    for word in words:
        is_space = len(word) == 1 and word[0][0] == " "
        candidate = current_line + word
        if not current_line or width_of(candidate) <= max_width:
            current_line = candidate
        elif is_space:
            # Space at the end of a full line: drop it, start a new line.
            lines.append(current_line)
            current_line = []
        else:
            lines.append(current_line)
            current_line = word
    if current_line or not lines:
        lines.append(current_line)
    cleaned = []
    for line in lines:
        while line and line[0][0] == " ":
            line = line[1:]
        cleaned.append(_merge_runs(line))
    return cleaned


def _wrap_pdf_text(pdf, text, font, size, max_width, letter_spacing):
    """Wrap a paragraph to the box width, like a Fabric Textbox."""
    def width_of(line):
        width = pdf.stringWidth(line, font, size)
        if letter_spacing and len(line) > 1:
            width += letter_spacing * (len(line) - 1)
        return width

    def break_word(word):
        parts, current = [], ""
        for ch in word:
            if width_of(current + ch) <= max_width or not current:
                current += ch
            else:
                parts.append(current)
                current = ch
        if current:
            parts.append(current)
        return parts

    words = []
    for word in text.split(" "):
        words.extend(break_word(word) if width_of(word) > max_width else [word])
    lines, current = [], ""
    for word in words:
        candidate = word if not current else current + " " + word
        if width_of(candidate) <= max_width or not current:
            current = candidate
        else:
            lines.append(current)
            current = word
    if current or not lines:
        lines.append(current)
    return lines


def _draw_pdf_text(pdf, obj, w, h, unit_x, unit_y, ghost_color=None):
    fill = ghost_color or obj.get("fill", "#000000")
    size = float(obj.get("fontSize", 32)) * float(obj.get("scaleY", 1)) * unit_y
    line_height = float(obj.get("lineHeight", 1.2))
    letter_spacing = float(obj.get("letterSpacing", 0)) * unit_x
    scale_y = float(obj.get("scaleY", 1))
    font_cache = {}

    def run_font(style):
        key = _style_key(style)
        if key not in font_cache:
            font_cache[key] = resolve_pdf_font({"fontFamily": style.get("fontFamily", "Manrope"), "fontWeight": style.get("fontWeight"), "fontStyle": style.get("fontStyle")})
        return font_cache[key]

    def run_size(style):
        return float(style.get("fontSize", obj.get("fontSize", 32))) * scale_y * unit_y

    def width_of(seq):
        total = 0.0
        for ch, style in seq:
            total += pdf.stringWidth(ch, run_font(style), run_size(style))
        if len(seq) > 1:
            total += letter_spacing * (len(seq) - 1)
        return total

    def run_width(text, style):
        width = pdf.stringWidth(text, run_font(style), run_size(style))
        if len(text) > 1:
            width += letter_spacing * (len(text) - 1)
        return width

    # Character spacing lives on the text object, not the canvas.
    text_obj = pdf.beginText()
    text_obj.setFillColor(HexColor(fill))
    if letter_spacing:
        text_obj.setCharSpace(letter_spacing)
    char_lines = _char_styles(obj)
    lines = []
    for li, paragraph in enumerate(str(obj.get("text", "")).splitlines()):
        chars = char_lines[li] if li < len(char_lines) else []
        if obj.get("type", "").lower() == "textbox":
            lines.extend(_wrap_styled_chars(chars, width_of, w))
        else:
            lines.append(_merge_runs(chars))
    underlines = []
    for idx, runs in enumerate(lines):
        total_chars = sum(len(text) for text, _ in runs)
        # Visual line width (the trailing char space after the last
        # glyph is not part of it); setCharSpace adds one space after
        # every glyph shown, so runs just follow each other.
        line_width = sum(run_width(text, style) for text, style in runs)
        if total_chars > 1:
            line_width += letter_spacing * (total_chars - 1)
        text_align = obj.get("textAlign", "left")
        text_x = -w / 2 if text_align == "left" else -line_width / 2 if text_align == "center" else w / 2 - line_width
        baseline = h / 2 - size * line_height * idx - size
        text_obj.setTextOrigin(text_x, baseline)
        run_x = text_x
        for text, style in runs:
            run_fill = ghost_color or style.get("fill", fill)
            text_obj.setFont(run_font(style), run_size(style))
            text_obj.setFillColor(HexColor(run_fill))
            text_obj.textOut(text)
            if style.get("underline"):
                run_w = run_width(text, style)
                underlines.append((run_x, run_x + run_w, baseline - run_size(style) * 0.12, run_size(style), run_fill))
            # Advance: string width + one char space after each glyph.
            run_x += pdf.stringWidth(text, run_font(style), run_size(style)) + letter_spacing * len(text)
    if letter_spacing:
        # Tc is graphics state, not text state: it survives ET, so
        # without this reset a letter-spaced text would spread every
        # string drawn after it on the page. Same fix as the
        # certificate kicker below.
        text_obj.setCharSpace(0)
    pdf.drawText(text_obj)
    for x0, x1, y, run_size_value, run_fill in underlines:
        pdf.setStrokeColor(HexColor(run_fill))
        pdf.setLineWidth(max(0.5, run_size_value * 0.06))
        pdf.line(x0, y, x1, y)


def _draw_pdf_shape(pdf, obj, w, h, unit_x, unit_y, ghost_color=None):
    kind = obj.get("type", "").lower()
    fill = ghost_color or obj.get("fill", "#000000")
    pdf.setFillColor(HexColor(fill))
    stroke = None if ghost_color else obj.get("stroke")
    if stroke and float(obj.get("strokeWidth", 0)):
        pdf.setStrokeColor(HexColor(stroke))
        pdf.setLineWidth(float(obj.get("strokeWidth", 1)) * (unit_x + unit_y) / 2)
    if kind in ("circle", "ellipse"):
        pdf.ellipse(-w / 2, -h / 2, w / 2, h / 2, fill=1, stroke=bool(stroke))
    elif kind == "triangle":
        path = pdf.beginPath()
        path.moveTo(0, h / 2)
        path.lineTo(w / 2, -h / 2)
        path.lineTo(-w / 2, -h / 2)
        path.close()
        pdf.drawPath(path, fill=1, stroke=bool(stroke))
    elif kind in ("polygon", "polyline") and obj.get("points"):
        path = pdf.beginPath()
        points = obj["points"]
        path.moveTo(-w / 2 + float(points[0].get("x", 0)) * unit_x, h / 2 - float(points[0].get("y", 0)) * unit_y)
        for point in points[1:]:
            path.lineTo(-w / 2 + float(point.get("x", 0)) * unit_x, h / 2 - float(point.get("y", 0)) * unit_y)
        if kind == "polygon":
            path.close()
        pdf.drawPath(path, fill=1 if kind == "polygon" else 0, stroke=1)
    elif kind in ("line", "arrow"):
        pdf.line(-w / 2, 0, w / 2, 0)
    else:
        pdf.roundRect(-w / 2, -h / 2, w, h, float(obj.get("rx", 0)) * unit_x, fill=1, stroke=bool(stroke))


# Niveaux de compression PDF : (résolution cible des images en ppp,
# qualité JPEG). Sans compression, les images sont embarquées en
# 300 ppp sans perte, ce qui donne des portfolios de plusieurs
# dizaines de Mo, impossibles à envoyer. Les niveaux ci-dessous
# ré-encodent les photos en JPEG (DCTDecode dans le PDF) à une
# résolution d'écran : perte presque invisible, poids divisé.
PDF_COMPRESS_LEVELS = {
    "balanced": (200, 82),
    "light": (150, 72),
    "xlight": (110, 62),
    "minimal": (85, 52),
}


def _jpeg_reader(image, quality):
    """Encode une image opaque en JPEG et retourne un ImageReader sur
    les octets, pour un embarquement DCTDecode compact dans le PDF.
    L'alpha éventuel est aplati sur blanc : à n'utiliser que pour des
    images opaques sans coins arrondis."""
    if image.mode == "RGBA":
        background = Image.new("RGB", image.size, "white")
        background.paste(image, mask=image.getchannel("A"))
        image = background
    elif image.mode != "RGB":
        image = image.convert("RGB")
    buffer = BytesIO()
    image.save(buffer, "JPEG", quality=quality, optimize=True, progressive=True)
    buffer.seek(0)
    return ImageReader(buffer)


def _draw_pdf_image(pdf, obj, w, h, unit_x, unit_y, ghost_color=None, compress=None):
    if ghost_color:
        # A photo's shadow is a solid rectangle in the shadow colour.
        pdf.setFillColor(HexColor(ghost_color))
        pdf.rect(-w / 2, -h / 2, w, h, fill=1, stroke=0)
        return
    try:
        src = obj.get("src", "")
        image = fetch_image(src)
        image = _crop_image(image, obj)
        image = apply_image_settings(image, obj)
        image = image.convert("RGBA")
        # ReportLab ne peut pas embarquer le JPEG tel quel : l'image est
        # décodée en entier puis ré-encodée. Une image de 100 Mo en RGBA
        # pèse plusieurs centaines de Mo, on la ramène donc à la
        # résolution utile de l'export (300 ppp sur sa boîte, moins en
        # mode compressé) avant composition.
        dpi, jpeg_quality = PDF_COMPRESS_LEVELS.get(compress, (300, None))
        target_w = max(1, int(w * dpi / 72))
        target_h = max(1, int(h * dpi / 72))
        if image.width > target_w or image.height > target_h:
            image.thumbnail((target_w, target_h), Image.Resampling.LANCZOS)
        opacity = max(0, min(1, float(obj.get("opacity", 1))))
        if opacity < 1:
            image.putalpha(image.getchannel("A").point(lambda value: int(value * opacity)))
        radius = int(float(obj.get("cornerRadius", 0)) * image.width / max(1, float(obj.get("width", image.width))))
        if radius:
            mask = Image.new("L", image.size, 0)
            ImageDraw.Draw(mask).rounded_rectangle((0, 0, image.width - 1, image.height - 1), radius, fill=255)
            image.putalpha(mask)
        # En mode compressé, une photo opaque sans coins arrondis est
        # ré-encodée en JPEG : c'est là que se gagne l'essentiel du
        # poids. Une image avec transparence réelle (détourage, coins
        # arrondis, opacité partielle) garde le chemin RGBA pour ne
        # pas perdre son alpha.
        alpha_min, alpha_max = image.getchannel("A").getextrema()
        if jpeg_quality and opacity >= 1 and not radius and alpha_min == 255:
            pdf.drawImage(_jpeg_reader(image, jpeg_quality), -w / 2, -h / 2, w, h)
        else:
            pdf.drawImage(ImageReader(image), -w / 2, -h / 2, w, h, mask="auto")
        if obj.get("stroke") and float(obj.get("strokeWidth", 0)):
            pdf.setStrokeColor(HexColor(obj["stroke"]))
            pdf.setLineWidth(float(obj["strokeWidth"]) * (unit_x + unit_y) / 2)
            pdf.roundRect(-w / 2, -h / 2, w, h, radius * unit_x, fill=0, stroke=1)
    except (OSError, ValueError):
        pdf.setFillColor(HexColor("#e7e5e4"))
        pdf.rect(-w / 2, -h / 2, w, h, fill=1, stroke=0)


def _draw_pdf_object(pdf, obj, w, h, unit_x, unit_y, ghost_color=None, compress=None):
    kind = obj.get("type", "").lower()
    if kind in ("i-text", "textbox", "text"):
        _draw_pdf_text(pdf, obj, w, h, unit_x, unit_y, ghost_color)
    elif kind in ("image", "path") and (obj.get("src") or obj.get("data")):
        _draw_pdf_image(pdf, obj, w, h, unit_x, unit_y, ghost_color, compress)
    else:
        _draw_pdf_shape(pdf, obj, w, h, unit_x, unit_y, ghost_color)


def export_pdf(project, compress=None):
    # Les images sont téléchargées en parallèle avant le rendu, pour
    # que le total ne dépasse pas la durée max de la fonction. En cas
    # d'échec du préchargement, le rendu retombe sur le téléchargement
    # direct image par image (fetch_image).
    try:
        prefetch_images(project)
    except Exception:
        pass
    try:
        prefetch_fonts(project)
    except Exception:
        pass
    pages = project.get("pages") or [project]
    # Sélection de pages (comme Canva) : exportPages est une liste
    # d'indices 0-based des pages à inclure, dans l'ordre du design.
    # Absente ou vide = toutes les pages. Les indices invalides sont
    # ignorés ; si aucun ne survit, on exporte tout plutôt que rien.
    selected = project.get("exportPages")
    if isinstance(selected, list) and selected:
        chosen = [pages[i] for i in selected if isinstance(i, int) and 0 <= i < len(pages)]
        if chosen:
            pages = chosen
    output = BytesIO()
    pdf = pdf_canvas.Canvas(output, pageCompression=1)
    for page in pages:
        page_width = float(page.get("width", 1080))
        page_height = float(page.get("height", 1080))
        # Les dimensions physiques doivent correspondre aux pixels a 96 ppp
        # (l'editeur maintient ce rapport). Si la largeur et la hauteur
        # impliquent des resolutions incoherentes, la taille physique
        # stockee est fausse : elle ecraserait le texte horizontalement
        # et pousserait les images hors page. On retombe alors sur 96 ppp.
        phys_w = page.get("physicalWidthMm")
        phys_h = page.get("physicalHeightMm")
        use_phys = False
        if phys_w is not None and phys_h is not None:
            try:
                dpi_x = page_width / (float(phys_w) / 25.4)
                dpi_y = page_height / (float(phys_h) / 25.4)
                if 50 <= dpi_x <= 600 and 50 <= dpi_y <= 600 and abs(dpi_x - dpi_y) / max(dpi_x, dpi_y) < 0.02:
                    use_phys = True
            except (TypeError, ValueError, ZeroDivisionError):
                use_phys = False
        if use_phys:
            width = float(phys_w) * 72 / 25.4
            height = float(phys_h) * 72 / 25.4
        else:
            width = page_width * 72 / 96
            height = page_height * 72 / 96
        unit_x, unit_y = width / page_width, height / page_height
        pdf.setPageSize((width, height))
        if page.get("background", "#ffffff") != "transparent":
            pdf.setFillColor(HexColor(page.get("background", "#ffffff")))
            pdf.rect(0, 0, width, height, fill=1, stroke=0)
        for obj in page.get("objects", []):
            left = float(obj.get("left", 0)) * unit_x
            top = height - float(obj.get("top", 0)) * unit_y
            w = float(obj.get("width", 100)) * float(obj.get("scaleX", 1)) * unit_x
            h = float(obj.get("height", 100)) * float(obj.get("scaleY", 1)) * unit_y
            pdf.saveState()
            pdf.translate(left + w / 2, top - h / 2)
            pdf.rotate(-float(obj.get("angle", 0)))
            # Retournement (flipX/flipY) : miroir autour du centre,
            # comme Fabric. Il s'applique aussi à l'ombre (dessinée
            # dans le même bloc) : son décalage se retourne avec.
            if obj.get("flipX"):
                pdf.scale(-1, 1)
            if obj.get("flipY"):
                pdf.scale(1, -1)
            if hasattr(pdf, "setFillAlpha"):
                pdf.setFillAlpha(min(1, max(0, float(obj.get("opacity", 1)))))
            shadow = _shadow(obj)
            if shadow:
                # Solid offset copy first (no blur — ReportLab cannot blur).
                try:
                    shadow_color = str(shadow.get("color", "#000000"))
                    offset_x = float(shadow.get("offsetX", 0)) * unit_x
                    offset_y = float(shadow.get("offsetY", 0)) * unit_y
                    pdf.saveState()
                    pdf.translate(offset_x, -offset_y)
                    _draw_pdf_object(pdf, obj, w, h, unit_x, unit_y, ghost_color=shadow_color)
                    pdf.restoreState()
                except (ValueError, TypeError):
                    pass
            _draw_pdf_object(pdf, obj, w, h, unit_x, unit_y, compress=compress)
            pdf.restoreState()
        pdf.showPage()
    pdf.save()
    return output.getvalue()

# ---------------------------------------------------------------- raster export
# Adapted from Atelier app/services/export_image.py. Changes: fonts come
# from the bundled api/atelier/fonts directory (the original fell back to a tiny
# bitmap font on servers without DejaVu), letter-spacing is drawn
# character by character, and shadows get the same solid offset copy
# as in the PDF renderer.


def _raster_font(size, family="Manrope", bold=False, italic=False):
    candidates = []
    key = (family, bold, italic if family != "Manrope" else False)
    filename = _FONT_FILES.get(key)
    if filename:
        candidates.append(FONTS_DIR / filename)
    if family.strip().lower() not in _FONT_FAMILY_MAP:
        # Police Google : TTF téléchargé et mis en cache, sinon repli DejaVu.
        path = _download_google_font(family, bold, italic)
        if path is not None:
            candidates.insert(0, path)
    candidates.append(FONTS_DIR / "DejaVuSans-Bold.ttf" if bold else FONTS_DIR / "DejaVuSans.ttf")
    for candidate in candidates:
        try:
            return ImageFont.truetype(str(candidate), max(1, int(size)))
        except OSError:
            continue
    return ImageFont.load_default()


def _color(value, default=(0, 0, 0, 255)):
    if not isinstance(value, str) or not value.startswith("#"):
        return default
    raw = value[1:]
    try:
        if len(raw) == 3:
            raw = "".join(char * 2 for char in raw)
        if len(raw) == 6:
            return tuple(bytes.fromhex(raw)) + (255,)
    except ValueError:
        pass
    return default


def _wrap_raster_text(text, font, max_width, letter_spacing):
    """Wrap a paragraph to the box width, like a Fabric Textbox."""
    def width_of(line):
        return sum(font.getlength(ch) for ch in line) + letter_spacing * max(0, len(line) - 1)

    def break_word(word):
        parts, current = [], ""
        for ch in word:
            if width_of(current + ch) <= max_width or not current:
                current += ch
            else:
                parts.append(current)
                current = ch
        if current:
            parts.append(current)
        return parts

    words = []
    for word in text.split(" "):
        words.extend(break_word(word) if width_of(word) > max_width else [word])
    lines, current = [], ""
    for word in words:
        candidate = word if not current else current + " " + word
        if width_of(candidate) <= max_width or not current:
            current = candidate
        else:
            lines.append(current)
            current = word
    if current or not lines:
        lines.append(current)
    return lines


def _draw_raster_text(draw, obj, element, margin, width, height, scale, ghost_color=None):
    text = str(obj.get("text", ""))
    size = float(obj.get("fontSize", 32)) * float(obj.get("scaleY", 1)) * scale
    fill = _color(ghost_color or obj.get("fill", "#000000"))
    letter_spacing = float(obj.get("letterSpacing", 0)) * scale
    line_height = int(float(obj.get("fontSize", 32)) * float(obj.get("lineHeight", 1.2)) * scale)
    scale_y = float(obj.get("scaleY", 1))
    font_cache = {}

    def run_font(style):
        key = _style_key(style)
        if key not in font_cache:
            run_size = max(1, int(float(style.get("fontSize", obj.get("fontSize", 32))) * scale_y * scale))
            font_cache[key] = _raster_font(run_size, str(style.get("fontFamily", "Manrope") or "Manrope"), bool(style.get("fontWeight") == "bold"), bool(style.get("fontStyle") == "italic"))
        return font_cache[key]

    def width_of(seq):
        total = 0.0
        for ch, style in seq:
            total += run_font(style).getlength(ch)
        if len(seq) > 1:
            total += letter_spacing * (len(seq) - 1)
        return total

    char_lines = _char_styles(obj)
    lines = []
    for li, paragraph in enumerate(text.splitlines() or [""]):
        chars = char_lines[li] if li < len(char_lines) else []
        if obj.get("type", "").lower() == "textbox":
            lines.extend(_wrap_styled_chars(chars, width_of, width))
        else:
            lines.append(_merge_runs(chars))
    for index, runs in enumerate(lines):
        y = margin + index * line_height
        align = obj.get("textAlign", "left")
        total_chars = sum(len(text) for text, _ in runs)
        line_width = 0.0
        for text, style in runs:
            line_width += sum(run_font(style).getlength(ch) for ch in text)
        if total_chars > 1:
            line_width += letter_spacing * (total_chars - 1)
        start_x = margin if align == "left" else margin + (width - line_width) / 2 if align == "center" else margin + width - line_width
        x = start_x
        for text, style in runs:
            font = run_font(style)
            run_fill = fill if ghost_color else _color(style.get("fill", obj.get("fill", "#000000")))
            run_size = float(style.get("fontSize", obj.get("fontSize", 32))) * scale_y * scale
            run_start = x
            if letter_spacing:
                for ch in text:
                    draw.text((x, y), ch, font=font, fill=run_fill)
                    x += font.getlength(ch) + letter_spacing
                run_end = x - letter_spacing
            else:
                draw.text((x, y), text, font=font, fill=run_fill)
                run_end = x + font.getlength(text)
                x = run_end
            if style.get("underline") and not ghost_color:
                draw.line((run_start, y + int(run_size * 1.05), run_end, y + int(run_size * 1.05)), fill=run_fill, width=max(1, int(scale)))


def _render_object(obj, scale, ghost_color=None):
    width = max(1, int(float(obj.get("width", 100)) * float(obj.get("scaleX", 1)) * scale))
    height = max(1, int(float(obj.get("height", 100)) * float(obj.get("scaleY", 1)) * scale))
    if width > 12000 or height > 12000 or width * height > 40_000_000:
        raise ValueError("Cet élément est trop grand pour être exporté.")
    kind = obj.get("type", "rect").lower()
    shadow = _shadow(obj)
    extra = 0
    if shadow and not ghost_color:
        extra = int(max(abs(float(shadow.get("offsetX", 0))), abs(float(shadow.get("offsetY", 0)))) * scale) + 2
    margin = 4 + extra
    element = Image.new("RGBA", (width + margin * 2, height + margin * 2), (0, 0, 0, 0))
    draw = ImageDraw.Draw(element)
    fill = _color(ghost_color or obj.get("fill", "#000000"))
    stroke = _color(obj.get("stroke", "#000000"))
    stroke_width = 0 if ghost_color else max(0, int(float(obj.get("strokeWidth", 0)) * scale))
    box = (margin, margin, margin + width - 1, margin + height - 1)

    if shadow and not ghost_color:
        # Shadow first (behind the shape): solid offset copy, no blur.
        ghost = _render_object(obj, scale, ghost_color=str(shadow.get("color", "#000000")))
        offset_x = int(float(shadow.get("offsetX", 0)) * scale)
        offset_y = int(float(shadow.get("offsetY", 0)) * scale)
        element.alpha_composite(ghost, (extra + offset_x, extra + offset_y))

    if kind in ("image", "path") and (obj.get("src") or obj.get("data")):
        if ghost_color:
            draw.rectangle(box, fill=fill)
        else:
            try:
                image = fetch_image(obj.get("src", ""))
                image = _crop_image(image, obj)
                image = apply_image_settings(image, obj)
                # ImageOps.fit réduit déjà à la boîte cible, mais
                # l'image décodée en entier reste en mémoire : on la
                # ramène d'abord à 2× la boîte (qualité gardée).
                if image.width > width * 2 or image.height > height * 2:
                    image.thumbnail((width * 2, height * 2), Image.Resampling.LANCZOS)
                image = ImageOps.fit(image, (width, height))
                radius = int(float(obj.get("rx", obj.get("cornerRadius", 0))) * scale)
                if radius:
                    mask = Image.new("L", (width, height), 0)
                    ImageDraw.Draw(mask).rounded_rectangle((0, 0, width - 1, height - 1), radius, fill=255)
                    image.putalpha(mask)
                element.alpha_composite(image, (margin, margin))
                if stroke_width:
                    draw.rounded_rectangle(box, radius=radius, outline=stroke, width=stroke_width)
            except (OSError, ValueError, Image.DecompressionBombError):
                draw.rectangle(box, fill="#e7e5e4", outline="#a8a29e", width=2)
    elif kind in ("i-text", "textbox", "text"):
        _draw_raster_text(draw, obj, element, margin, width, height, scale, ghost_color)
    elif kind in ("circle", "ellipse"):
        draw.ellipse(box, fill=fill, outline=stroke if stroke_width else None, width=stroke_width)
    elif kind in ("triangle", "triangle-shape"):
        draw.polygon(((margin + width / 2, margin), (margin + width, margin + height), (margin, margin + height)), fill=fill, outline=stroke if stroke_width else None)
    elif kind in ("polygon", "polyline") and obj.get("points"):
        points = [
            (
                margin + float(point.get("x", 0)) * width / max(1, float(obj.get("width", 100))),
                margin + float(point.get("y", 0)) * height / max(1, float(obj.get("height", 100))),
            )
            for point in obj["points"]
        ]
        if kind == "polyline":
            draw.line(points, fill=stroke if stroke_width else fill, width=max(1, stroke_width))
        else:
            draw.polygon(points, fill=fill, outline=stroke if stroke_width else None)
    elif kind in ("line", "arrow"):
        draw.line((margin, margin + height / 2, margin + width, margin + height / 2), fill=stroke if stroke_width else fill, width=max(1, stroke_width))
        if kind == "arrow":
            size = max(8, int(height * 0.25))
            draw.polygon(((margin + width, margin + height / 2), (margin + width - size, margin + height / 2 - size), (margin + width - size, margin + height / 2 + size)), fill=fill)
    elif kind in ("star",):
        points = []
        for i in range(10):
            radius = (min(width, height) / 2) * (1 if i % 2 == 0 else 0.45)
            angle = -math.pi / 2 + i * math.pi / 5
            points.append((margin + width / 2 + radius * math.cos(angle), margin + height / 2 + radius * math.sin(angle)))
        draw.polygon(points, fill=fill, outline=stroke if stroke_width else None)
    else:
        radius = int(float(obj.get("rx", obj.get("cornerRadius", 0))) * scale)
        if radius:
            draw.rounded_rectangle(box, radius=radius, fill=fill, outline=stroke if stroke_width else None, width=stroke_width)
        else:
            draw.rectangle(box, fill=fill, outline=stroke if stroke_width else None, width=stroke_width)

    # Retournement (flipX/flipY) : miroir de la tuile entière, ombre
    # comprise, comme Fabric (le retournement fait partie de la
    # transformation locale de l'objet, avant la rotation). Pas dans
    # l'appel fantôme (ombre) : la tuile est retournée une seule fois,
    # à la fin, sinon l'ombre serait retournée deux fois et reviendrait
    # à l'endroit.
    if not ghost_color:
        if obj.get("flipX"):
            element = ImageOps.mirror(element)
        if obj.get("flipY"):
            element = ImageOps.flip(element)
    opacity = min(1.0, max(0.0, float(obj.get("opacity", 1))))
    if opacity < 1:
        element.putalpha(element.getchannel("A").point(lambda value: int(value * opacity)))
    angle = float(obj.get("angle", 0))
    if angle:
        element = element.rotate(angle, expand=True, resample=Image.Resampling.BICUBIC)
    return element


def render_page(page, scale=2):
    width = max(1, int(float(page.get("width", 1080)) * scale))
    height = max(1, int(float(page.get("height", 1080)) * scale))
    if width > 24000 or height > 24000 or width * height > 80_000_000:
        raise ValueError("La page dépasse la limite de taille pour le rendu.")
    background = page.get("background", "#ffffff")
    canvas = Image.new("RGBA", (width, height), _color(background, (255, 255, 255, 0)) if background != "transparent" else (0, 0, 0, 0))
    for obj in page.get("objects", []):
        element = _render_object(obj, scale)
        x = float(obj.get("left", 0)) * scale + float(obj.get("width", 100)) * float(obj.get("scaleX", 1)) * scale / 2 - element.width / 2
        y = float(obj.get("top", 0)) * scale + float(obj.get("height", 100)) * float(obj.get("scaleY", 1)) * scale / 2 - element.height / 2
        canvas.alpha_composite(element, (int(x), int(y)))
    return canvas


def export_raster(project, fmt="JPEG", dpi=150):
    try:
        prefetch_images(project)
    except Exception:
        pass
    try:
        prefetch_fonts(project)
    except Exception:
        pass
    page = project.get("pages", [project])[0]
    physical_width = page.get("physicalWidthMm")
    scale = float(physical_width) * dpi / 25.4 / float(page.get("width", 1080)) if physical_width else dpi / 96
    scale = max(1, min(4, scale))
    if float(page.get("width", 1080)) * float(page.get("height", 1080)) * scale * scale > 80_000_000:
        raise ValueError("La page est trop grande pour être exportée en image.")
    image = render_page(page, scale)
    output = BytesIO()
    if fmt.upper() in ("JPG", "JPEG"):
        if image.mode == "RGBA":
            background = Image.new("RGB", image.size, "white")
            background.paste(image, mask=image.getchannel("A"))
            image = background
        image.save(output, "JPEG", quality=95, dpi=(dpi, dpi), optimize=True)
    else:
        image.save(output, "PNG", dpi=(dpi, dpi), optimize=True)
    return output.getvalue()


# ---------------------------------------------------------------- FastAPI app
# Publication feed (api/social.py): mounted on this same app, NOT a second
# FastAPI app. Vercel serves this file for both /api/atelier/export/* and
# /api/social/* (see the rewrites in vercel.json); the routes are declared
# at their full public paths, which is what the ASGI app sees after the
# rewrite. The standalone `app` object in api/social.py is the scaffold's
# own app, kept only so the scaffold tests can import it — it is not served.
# The `api.*` imports below need the repo root on sys.path; Vercel does not
# guarantee it, so add it explicitly (no-op locally / in the scaffold tests,
# where the root is already on the path).
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy.exc import SQLAlchemyError  # noqa: E402
from api.social import handle_database_error, router as social_router  # noqa: E402

app = FastAPI(title="SANAA Atelier export", version="1.0.0")
app.include_router(social_router)
# Same DB-error mapping as the scaffold's standalone app (503, not 500).
app.add_exception_handler(SQLAlchemyError, handle_database_error)


@app.get("/api/atelier/export/health")
async def health():
    return {"status": "ok"}


def _export(format_name: str, project: dict, request: Request):
    user_id = verify_session(request)
    if not user_id:
        return JSONResponse({"detail": "Connectez-vous pour exporter."}, status_code=401)
    fmt = format_name.lower()
    # pdf = haute qualité, pdf-balanced / pdf-light / pdf-xlight /
    # pdf-minimal = niveaux de compression, du plus doux (qualité 82)
    # au plus fort, comme iLovePDF.
    pdf_compress = {
        "pdf": None,
        "pdf-balanced": "balanced",
        "pdf-light": "light",
        "pdf-xlight": "xlight",
        "pdf-minimal": "minimal",
    }
    if fmt not in pdf_compress and fmt not in ("jpg", "jpeg", "png"):
        return JSONResponse({"detail": "Format d’export non pris en charge."}, status_code=400)
    try:
        validate_document(project)
    except ValueError as error:
        return JSONResponse({"detail": str(error)}, status_code=422)
    name = re.sub(r"[^a-zA-Z0-9_-]+", "-", project.get("name", "design")).strip("-") or "design"
    try:
        if fmt in pdf_compress:
            body = export_pdf(project, compress=pdf_compress[fmt])
            media = "application/pdf"
            extension = "pdf"
        else:
            extension = "jpg" if fmt in ("jpg", "jpeg") else "png"
            body = export_raster(project, "JPEG" if extension == "jpg" else "PNG", int(project.get("exportDpi", 300)))
            media = "image/jpeg" if extension == "jpg" else "image/png"
    except (OSError, ValueError, KeyError) as error:
        return JSONResponse({"detail": f"Impossible de créer l’export : {error}"}, status_code=422)
    return Response(body, media_type=media, headers={"Content-Disposition": f'attachment; filename="{name}.{extension}"'})


# ---------------------------------------------------------------- certificate PDF
# Server-side PDF for the Certificate Studio, rendered by the same
# Python function as the Atelier exports (same auth, same bundled
# fonts). The browser print dialog stays available; this route gives a
# real one-page PDF download instead. The QR code is drawn from the
# `qrcode` package (pure Python, Pillow only); if the package is ever
# missing the PDF still renders, with the certificate ID in text.
# The artwork image is fetched from R2 exactly like Atelier images
# (fetch_image); a missing image is skipped, never fatal.

_CERT_TEMPLATES = {
    # id: (align, kicker_spacing, title_size, ornament, paper_bg, ink, muted, accent)
    # Luxury paper tones (ivory, champagne, cream, charcoal) with a gold
    # accent throughout, matching the Certificate Studio templates.
    "classic": ("center", 3.0, 30, "double-rule", "#fbf7ee", "#231f18", "#8a7a55", "#b08d3e"),
    "minimal": ("left", 2.0, 26, "thin-rule", "#fdfbf6", "#1f1d1a", "#8a8172", "#b08d3e"),
    "gallery": ("center", 3.0, 30, "double-rule", "#fbf9f4", "#1c1a17", "#7a7264", "#b08d3e"),
    "heritage": ("center", 3.5, 30, "corners", "#f7efdc", "#2b2416", "#7a6a45", "#b08d3e"),
    "modern": ("left", 2.5, 32, "top-bar", "#f6f3ec", "#111111", "#5c5648", "#b08d3e"),
    "noir": ("center", 3.5, 30, "gold-rule", "#141210", "#f5f2eb", "#c9b896", "#c9a227"),
    "deco": ("center", 4.0, 30, "diamonds", "#fbf6ea", "#221d12", "#8a7a55", "#b08d3e"),
    "monogram": ("center", 3.0, 30, "watermark", "#fbf9f2", "#1f1c16", "#7a7264", "#b08d3e"),
    "ledger": ("left", 1.5, 26, "ruled", "#f8f5ec", "#2a261d", "#6b6558", "#b08d3e"),
    "ribbon": ("center", 3.0, 30, "band", "#fdfaf3", "#1e1a14", "#7a7264", "#b08d3e"),
}


def _wrap(text, font, size, max_width, pdf):
    words = str(text or "").split()
    lines, current = [], ""
    for word in words:
        trial = f"{current} {word}".strip()
        if pdf.stringWidth(trial, font, size) <= max_width or not current:
            current = trial
        else:
            lines.append(current)
            current = word
    if current:
        lines.append(current)
    return lines or [""]


# ---------------------------------------------------------------- reference designs PDF
# Eleven layouts reproduced from Kabeya's references (15 Dec 2026), every
# text editable in the studio, QR code in each, gold foil effect on the
# ornamental frames / cream minimal / vintage (metallic gradient text and
# frames, not flat yellow). Classic Gold and Atelier Noir keep the
# original renderer below, untouched.

_CERT_NEW_TEMPLATES = {
    "split", "ornate", "floral", "baroque", "creme", "beige",
    "papier", "vintage", "cadre", "edition", "dechire",
}

_CERT_BG = {
    "split": "#ffffff", "ornate": "#fdfcf8", "floral": "#fefefb",
    "baroque": "#fffdf6", "creme": "#fbf8f1", "beige": "#f6f1e7",
    "papier": "#f7f4ec", "vintage": "#f3ead8", "cadre": "#f8f3e9",
    "edition": "#ffffff", "dechire": "#ffffff",
}


def _cert_font(family, bold=False, italic=False):
    """ReportLab font name for a Google family, Times/Helvetica fallback."""
    _register_fonts()
    path = None
    try:
        path = _download_google_font(family, bold, italic)
    except Exception:
        path = None
    if path:
        name = f"Cert-{family}-{'B' if bold else ''}{'I' if italic else ''}".replace(" ", "")
        try:
            pdfmetrics.getFont(name)
            return name
        except KeyError:
            pass
        try:
            pdfmetrics.registerFont(TTFont(name, str(path)))
            return name
        except Exception:
            pass
    return _fallback_pdf_font(family.strip().lower(), bold, italic)


def _cert_gold_text(pdf, text, family, size, x, y, align="left"):
    """Metallic gold foil text: gradient clipped through the glyphs."""
    try:
        from PIL import Image as PILImage, ImageDraw as PILDraw, ImageFont as PILFont

        path = _download_google_font(family, False, False)
        if not path:
            raise ValueError("no font file")
        scale = 4
        font = PILFont.truetype(str(path), int(size * scale))
        probe = PILDraw.Draw(PILImage.new("RGBA", (10, 10)))
        bbox = probe.textbbox((0, 0), text, font=font)
        w = max(1, bbox[2] - bbox[0])
        h = max(1, bbox[3] - bbox[1])
        mask = PILImage.new("L", (w, h), 0)
        PILDraw.Draw(mask).text((-bbox[0], -bbox[1]), text, font=font, fill=255)
        stops = [(0.0, (138, 106, 42)), (0.25, (201, 162, 39)), (0.45, (243, 221, 143)),
                 (0.62, (176, 141, 62)), (0.8, (232, 201, 106)), (1.0, (138, 106, 42))]
        grad = PILImage.new("RGB", (w, h))
        px = grad.load()
        for ix in range(w):
            t = ix / max(1, w - 1)
            for (t0, c0), (t1, c1) in zip(stops, stops[1:]):
                if t0 <= t <= t1:
                    f = (t - t0) / max(1e-6, t1 - t0)
                    col = tuple(int(c0[i] + (c1[i] - c0[i]) * f) for i in range(3))
                    break
            for iy in range(h):
                px[ix, iy] = col
        img = PILImage.new("RGBA", (w, h), (0, 0, 0, 0))
        img.paste(grad, (0, 0), mask)
        dw, dh = w / scale, h / scale
        dx = x - dw / 2 if align == "center" else x - dw if align == "right" else x
        pdf.drawImage(ImageReader(img), dx, y - dh * 0.22, dw, dh, mask="auto")
        return dw
    except Exception:
        font = _cert_font(family)
        pdf.setFont(font, size)
        pdf.setFillColor(HexColor("#b08d3e"))
        if align == "center":
            pdf.drawCentredString(x, y, text)
        elif align == "right":
            pdf.drawRightString(x, y, text)
        else:
            pdf.drawString(x, y, text)
        return pdf.stringWidth(text, font, size)


def _cert_gold_frame(pdf, x, y, w, h, width=7):
    """Gold foil frame: layered metallic strokes."""
    for i, col in enumerate(("#8a6a2a", "#e8c96a", "#b08d3e", "#f3dd8f", "#8a6a2a")):
        pdf.setStrokeColor(HexColor(col))
        pdf.setLineWidth(width / 5)
        inset = i * (width / 5)
        pdf.rect(x + inset, y + inset, w - inset * 2, h - inset * 2, fill=0, stroke=1)


def _export_certificate_reference(cfg, template):
    _register_fonts()
    paper = str(cfg.get("paperSize", "A4")).upper()
    landscape = str(cfg.get("orientation", "landscape")) == "landscape"
    page_w, page_h = (841.89, 595.27) if paper == "A4" and landscape else (595.27, 841.89) if paper == "A4" else (792.0, 612.0) if landscape else (612.0, 792.0)
    ink = "#17352c" if template == "split" else "#22252b" if template == "dechire" else "#2b2620"
    muted = "#6b6558"
    gold = "#b08d3e"
    margin = 38.0 if landscape else 46.0
    inner_w = page_w - margin * 2

    def txt(key, default=""):
        value = str(cfg.get(key) or "").strip()
        return value or default

    heading = txt("headingText", "Certificate of Authenticity")
    subheading = txt("subheadingText")
    title = txt("title", "Untitled")
    artist = txt("artist")
    issue = str(cfg.get("issueDate") or "")
    try:
        from datetime import date as _date

        parts = issue.split("-")
        pretty = _date(int(parts[0]), int(parts[1]), int(parts[2])).strftime("%d %B %Y") if len(parts) == 3 else issue
    except Exception:
        pretty = issue
    place = txt("place")
    edition_n = txt("editionNumber", "1")
    edition_size = txt("editionSize", "1")
    edition = txt("editionText") or (f"{edition_n} / 1: unique work" if edition_size == "1" else f"No. {edition_n} of {edition_size}")
    statement = txt("statementText") or (
        f"This document certifies that the work described above is an original work by {artist}, "
        f"issued {f'in {place} ' if place else ''}on {pretty}."
    )
    fields = [
        (txt("labelTitle", "Title of the Artwork"), title),
        (txt("labelArtist", "Artist"), artist),
        (txt("labelMedium", "Medium / Materials"), txt("medium", "—")),
        (txt("labelDimensions", "Dimensions"), txt("dimensions", "—")),
        (txt("labelYear", "Year Created"), txt("year", "—")),
        (txt("labelEdition", "Edition"), edition),
    ]
    try:
        price = float(cfg.get("priceUsd") or 0)
    except (TypeError, ValueError):
        price = 0
    if price > 0:
        fields.append((txt("labelPrice", "Price"), f"${price:,.0f}"))

    serif = _cert_font("Cormorant Garamond")
    serif_b = _cert_font("Cormorant Garamond", bold=True)
    serif_i = _cert_font("Cormorant Garamond", italic=True)
    script = _cert_font("Great Vibes")
    cinzel = _cert_font("Cinzel")
    cinzel_b = _cert_font("Cinzel", bold=True)
    playfair = _cert_font("Playfair Display")
    sans = _cert_font("DM Sans")

    output = BytesIO()
    pdf = pdf_canvas.Canvas(output, pageCompression=1)
    pdf.setPageSize((page_w, page_h))
    pdf.setFillColor(HexColor(_CERT_BG.get(template, "#ffffff")))
    pdf.rect(0, 0, page_w, page_h, fill=1, stroke=0)

    def draw(text, font, size, x, y, color=ink, align="left", spacing=0.0):
        pdf.setFont(font, size)
        pdf.setFillColor(HexColor(color))
        if spacing:
            width = pdf.stringWidth(text, font, size) + spacing * max(0, len(text) - 1)
            start = x - width / 2 if align == "center" else x - width if align == "right" else x
            obj = pdf.beginText()
            obj.setFont(font, size)
            obj.setFillColor(HexColor(color))
            obj.setCharSpace(spacing)
            obj.setTextOrigin(start, y)
            obj.textOut(text)
            obj.setCharSpace(0)
            pdf.drawText(obj)
        elif align == "center":
            pdf.drawCentredString(x, y, text)
        elif align == "right":
            pdf.drawRightString(x, y, text)
        else:
            pdf.drawString(x, y, text)

    def wrapped(text, font, size, x, y, max_w, leading, color=ink, align="left"):
        for line in _wrap(text, font, size, max_w, pdf):
            draw(line, font, size, x, y, color, align)
            y -= leading
        return y

    def image():
        url = str(cfg.get("imageUrl") or "")
        if not (cfg.get("showImage", True) and url):
            return None
        try:
            return fetch_image(url).convert("RGB")
        except Exception:
            return None

    img = image()

    def draw_image_cover(im, x, y, w, h):
        scale = max(w / im.width, h / im.height)
        cw, ch = int(w / scale), int(h / scale)
        left, top = (im.width - cw) // 2, (im.height - ch) // 2
        pdf.drawImage(ImageReader(im.crop((left, top, left + cw, top + ch))), x, y, w, h, mask="auto")

    def draw_image_fit(im, x, y_top, max_w, max_h, align="left"):
        scale = min(max_w / im.width, max_h / im.height)
        iw, ih = im.width * scale, im.height * scale
        ix = x + (max_w - iw) / 2 if align == "center" else x
        pdf.drawImage(ImageReader(im), ix, y_top - ih, iw, ih, mask="auto")
        return ih

    def field_rows(x, y, w, rows, underlined=False, ruled=False, size=13.5):
        for label, value in rows:
            draw(f"{label}:", serif_b, size, x, y)
            label_w = pdf.stringWidth(f"{label}: ", serif_b, size)
            lines = _wrap(value, serif, size, w - label_w, pdf)
            draw(lines[0], serif, size, x + label_w, y)
            y -= size + 7
            for extra in lines[1:]:
                draw(extra, serif, size, x + label_w, y)
                y -= size + 7
            if underlined or ruled:
                pdf.setStrokeColor(HexColor("#b8ab8e" if underlined else "#c9c2b2"))
                pdf.setLineWidth(0.6)
                pdf.line(x + (label_w if underlined else 0), y + size + 2, x + w, y + size + 2)
        return y

    def sign_block(x, y, w):
        sig = txt("signatureText")
        if sig:
            draw(sig, script, 30, x, y + 8)
        pdf.setStrokeColor(HexColor(ink))
        pdf.setLineWidth(0.7)
        pdf.line(x, y, x + w, y)
        draw(txt("signatureName"), serif_b, 13, x, y - 17)
        draw(txt("signatureLabel", "Artist's Signature"), serif, 11.5, x, y - 32, muted)

    def date_block(x, y, w):
        draw(f"{place}, {pretty}" if place else pretty, serif, 13.5, x, y + 8)
        pdf.setStrokeColor(HexColor(ink))
        pdf.setLineWidth(0.7)
        pdf.line(x, y, x + w, y)
        draw(txt("dateLabel", "Date"), serif, 11.5, x, y - 17, muted)

    def qr_block(x, y, size=76):
        verify_url = str(cfg.get("verifyUrl") or "").strip()
        payload = verify_url or f"Certificate of Authenticity {cfg.get('certificateId', '')}\n\"{title}\" by {artist}"
        try:
            import qrcode as qr_lib

            qr = qr_lib.QRCode(border=1)
            qr.add_data(payload)
            qr.make()
            qr_img = qr.make_image(fill_color="black", back_color="white").convert("RGB")
            pdf.drawImage(ImageReader(qr_img), x, y, size, size, mask="auto")
            draw(txt("qrCaption", "Scan to verify"), sans, 8.5, x + size / 2, y - 13, muted, "center")
        except Exception:
            pass

    def verify_foot(y=118):
        note_w = inner_w - 76 - 18
        ny = y + 52
        for line in _wrap(txt("verificationNote"), sans, 8.5, note_w, pdf)[:4]:
            draw(line, sans, 8.5, margin, ny, muted)
            ny -= 12
        draw(f"{txt('labelCertId', 'Certificate ID')}: {cfg.get('certificateId', '')}", sans, 8.5, margin, ny)
        qr_block(page_w - margin - 76, y - 24)

    def copyright_line(y=44):
        draw(f"{txt('copyrightText')} · {txt('labelCertId', 'Certificate ID')}: {cfg.get('certificateId', '')}",
             serif_i, 11, page_w / 2, y, muted, "center")

    top = page_h - margin

    if template == "split":
        panel_w = page_w * 0.42
        pdf.setFillColor(HexColor("#17352c"))
        pdf.rect(page_w - panel_w, 0, panel_w, page_h, fill=1, stroke=0)
        if img:
            draw_image_cover(img, page_w - panel_w, 0, panel_w, page_h)
            pdf.saveState()
            pdf.setFillColor(HexColor("#17352c"))
            pdf.setFillAlpha(0.18)
            pdf.rect(page_w - panel_w, 0, panel_w, page_h, fill=1, stroke=0)
            pdf.restoreState()
        last_word = heading.split(" ")[-1].upper()
        draw(last_word, playfair, 34 if landscape else 40, page_w - panel_w + 26, top - 40, "#ffffff")
        y = top - (56 if landscape else 70)
        title_size = 36 if landscape else 44
        for line in _wrap(heading.upper(), playfair, title_size, page_w - panel_w - margin + (30 if landscape else 120), pdf):
            draw(line, playfair, title_size, margin, y, "#17352c")
            y -= title_size + 6
        y -= 8 if landscape else 12
        y = wrapped(statement, serif, 14 if landscape else 15, margin, y, page_w - panel_w - margin * 1.6, 19 if landscape else 21)
        y -= 12 if landscape else 18
        y = field_rows(margin, y, page_w - panel_w - margin * 1.6, fields, size=12.5 if landscape else 13.5)
        sign_block(margin, 164 if landscape else 186, 170)
        date_block(margin + 200, 164 if landscape else 186, 170)
        verify_foot(86 if landscape else 98)

    elif template == "papier":
        draw(heading, serif_i, 38, page_w - margin, top - 30, ink, "right")
        y = top - (78 if landscape else 96)
        if img:
            draw_image_fit(img, margin, y, inner_w * 0.42, 185 if landscape else 215)
        wrapped(statement, serif, 13.5, margin, y - (205 if landscape else 238), inner_w * 0.42, 19)
        fy = field_rows(margin + inner_w * 0.5, y - 6, inner_w * 0.5, fields, ruled=True)
        cx, cy = page_w - margin - 44, fy - 58
        pdf.setStrokeColor(HexColor(ink))
        pdf.setLineWidth(1.2)
        pdf.circle(cx, cy, 38, fill=0, stroke=1)
        draw(f"{edition_n} / {edition_size}", serif_i, 22, cx, cy - 8, ink, "center")
        sign_block(margin, 128 if landscape else 138, 190)
        date_block(margin + 230, 128 if landscape else 138, 190)
        qr_block(page_w - margin - 76, 80 if landscape else 88)
        copyright_line(52)

    elif template == "edition":
        pdf.setStrokeColor(HexColor("#111111"))
        pdf.setLineWidth(14)
        pdf.rect(7, 7, page_w - 14, page_h - 14, fill=0, stroke=1)
        draw(txt("studioName") or artist.upper(), cinzel, 13, margin, top - 16, ink, spacing=2.2)
        draw(heading, playfair, 36, page_w - margin, top - 26, ink, "right")
        y = top - 84
        if img:
            draw_image_fit(img, margin, y, inner_w * 0.42, 195 if landscape else 235)
        sign_block(margin, 196 if landscape else 208, 190)
        date_block(margin, 128 if landscape else 138, 190)
        x = margin + inner_w * 0.5
        draw(f"“{title}”", script, 44, x, y - 30)
        draw(f"by {artist}", serif_i, 17, x, y - 62)
        draw(f"{txt('labelEdition', 'Edition')} No. {edition_n} of {edition_size}", serif, 16, x, y - 94)
        fy = field_rows(x, y - 132, inner_w * 0.5, [
            (txt("labelMedium", "Medium / Materials"), txt("medium", "—")),
            (txt("labelDimensions", "Dimensions"), txt("dimensions", "—")),
            (txt("labelYear", "Year Created"), txt("year", "—")),
            (txt("labelDetails", "Artwork Details"), statement),
        ])
        ny = 150
        for line in _wrap(txt("verificationNote"), sans, 8.5, inner_w * 0.5 - 96, pdf)[:4]:
            draw(line, sans, 8.5, x, ny, muted)
            ny -= 12
        draw(f"{txt('labelCertId', 'Certificate ID')}: {cfg.get('certificateId', '')}", sans, 8.5, x, ny)
        qr_block(page_w - margin - 76, 96)
        copyright_line(52)

    elif template == "dechire":
        blue = "#2456a6"
        draw("◆", sans, 18, margin, top - 14, blue)
        draw((txt("studioName") or artist).upper(), cinzel, 14, margin + 30, top - 14, ink, spacing=2.0)
        draw(heading.upper(), cinzel_b, 32, margin, top - 62, blue, spacing=1.6)
        y = top - 104
        if img:
            ih = draw_image_fit(img, margin, y, inner_w * 0.44, 195 if landscape else 290)
        else:
            ih = 0
        _cert_gold_text(pdf, title, "Great Vibes", 36 if landscape else 42, margin + inner_w * 0.22, y - ih - (34 if landscape else 44), "center")
        field_rows(margin + inner_w * 0.52, y - 8, inner_w * 0.48, [
            (txt("labelArtist", "Artist"), artist),
            ("Location", place or "—"),
            (txt("labelYear", "Year Created"), txt("year", "—")),
            (txt("labelMedium", "Medium / Materials"), txt("medium", "—")),
            (txt("labelDimensions", "Dimensions"), txt("dimensions", "—")),
            (txt("labelEdition", "Edition"), edition),
        ])
        wrapped(statement, serif, 13.5 if landscape else 14.5, margin, 198 if landscape else 238, inner_w, 19 if landscape else 20)
        sign_block(margin, 156 if landscape else 176, 190)
        date_block(margin + 230, 156 if landscape else 176, 190)
        qr_block(page_w - margin - 76, 102 if landscape else 122)
        copyright_line(52)

    else:
        # Framed family: ornate, floral, baroque, creme, beige, vintage, cadre.
        if template in ("baroque", "vintage"):
            _cert_gold_frame(pdf, 18, 18, page_w - 36, page_h - 36, width=9)
        elif template == "floral":
            pdf.setStrokeColor(HexColor("#a9b79b"))
            pdf.setLineWidth(5)
            pdf.rect(20, 20, page_w - 40, page_h - 40, fill=0, stroke=1)
            pdf.setLineWidth(0.8)
            pdf.rect(32, 32, page_w - 64, page_h - 64, fill=0, stroke=1)
        elif template == "ornate":
            pdf.setStrokeColor(HexColor("#9a8a6a"))
            pdf.setLineWidth(2.4)
            pdf.rect(20, 20, page_w - 40, page_h - 40, fill=0, stroke=1)
            pdf.setLineWidth(0.7)
            pdf.rect(30, 30, page_w - 60, page_h - 60, fill=0, stroke=1)
        elif template == "creme":
            pdf.setStrokeColor(HexColor("#d8c9a3"))
            pdf.setLineWidth(0.9)
            pdf.rect(22, 22, page_w - 44, page_h - 44, fill=0, stroke=1)
            for cx, cy, sx, sy in ((22, page_h - 22, 1, -1), (page_w - 22, page_h - 22, -1, -1), (22, 22, 1, 1), (page_w - 22, 22, -1, 1)):
                pdf.setStrokeColor(HexColor("#c2a15c"))
                pdf.setLineWidth(2)
                pdf.line(cx, cy, cx + 44 * sx, cy)
                pdf.line(cx, cy, cx, cy + 44 * sy)
                pdf.line(cx + 10 * sx, cy + 10 * sy, cx + 34 * sx, cy + 10 * sy)
                pdf.line(cx + 10 * sx, cy + 10 * sy, cx + 10 * sx, cy + 34 * sy)
        else:  # beige, cadre
            pdf.setStrokeColor(HexColor("#b39b6d" if template == "beige" else "#9a8a6a"))
            pdf.setLineWidth(0.9)
            pdf.rect(22, 22, page_w - 44, page_h - 44, fill=0, stroke=1)
            pdf.setLineWidth(0.5)
            pdf.rect(30, 30, page_w - 60, page_h - 60, fill=0, stroke=1)

        y = top - 26
        if template in ("creme", "beige"):
            caps_size = 33 if landscape else 40
            if template == "creme":
                _cert_gold_text(pdf, "CERTIFICATE", "Cinzel", caps_size, page_w / 2, y - 16, "center")
            else:
                draw("CERTIFICATE", cinzel, caps_size, page_w / 2, y - 16, ink, "center", spacing=7)
            draw("of Authenticity", script, 42 if landscape else 50, page_w / 2, y - (60 if landscape else 72), ink, "center")
            y -= 86 if landscape else 104
        elif template in ("ornate", "floral"):
            draw(heading, script, 46 if landscape else 56, page_w / 2, y - 30, ink, "center")
            y -= 62 if landscape else 76
        elif template == "vintage":
            _cert_gold_text(pdf, heading, "Great Vibes", 44 if landscape else 54, page_w / 2, y - 30, "center")
            y -= 62 if landscape else 76
        else:  # baroque, cadre
            head_size = 29 if landscape else 34
            if template == "baroque":
                _cert_gold_text(pdf, heading.upper(), "Cinzel", head_size, page_w / 2, y - 24, "center")
            else:
                draw(heading, playfair, head_size, page_w / 2, y - 24, ink, "center")
            y -= 48 if landscape else 58
        if subheading:
            draw(subheading, sans, 11, page_w / 2, y, gold if template == "baroque" else muted, "center", spacing=4.2)
            y -= 26
        y = wrapped(statement, serif, 13.5 if landscape else 14.5, page_w / 2, y - 4, inner_w * 0.92, 18 if landscape else 20, ink, "center")
        y -= 16 if landscape else 22
        grid_top = y
        img_h = 0
        if img:
            if template == "floral":
                img_h = draw_image_fit(img, margin + inner_w * 0.62, grid_top, inner_w * 0.38, min(280, page_h * (0.26 if landscape else 0.30)))
                fy = field_rows(margin, grid_top - 8, inner_w * 0.56, fields, underlined=True, size=12.5 if landscape else 13.5)
            else:
                img_h = draw_image_fit(img, margin, grid_top, inner_w * 0.34, min(280, page_h * (0.26 if landscape else 0.30)))
                fy = field_rows(margin + inner_w * 0.4, grid_top - 8, inner_w * 0.6, fields, underlined=True, size=12.5 if landscape else 13.5)
        else:
            fy = field_rows(margin + inner_w * 0.14, grid_top - 8, inner_w * 0.72, fields, underlined=True, size=12.5 if landscape else 13.5)
        # Special instructions sit below BOTH the image and the fields,
        # never at a fixed height that overlaps them in landscape.
        y = min(fy, grid_top - img_h) - 16 if landscape else 224
        special = txt("specialInstructions")
        if special:
            y = wrapped(f"Special Instructions: {special}", serif_i, 12 if landscape else 13, margin, y, inner_w, 16 if landscape else 18)
            y -= 8 if landscape else 10
        if template == "beige":
            foot_y = 156 if landscape else 178
            draw(f"Certified this {pretty.split(' ')[0]} Day of {' '.join(pretty.split(' ')[1:])}" + (f", in {place}" if place else ""),
                 serif, 14.5, margin, foot_y)
            sign_block(page_w - margin - 300, foot_y, 190)
            qr_block(page_w - margin - 76, 100 if landscape else 122)
        else:
            foot_y = 148 if landscape else 168
            sign_block(margin, foot_y, 190)
            date_block(margin + 220, foot_y, 170)
            if txt("studioName"):
                # Right of the date block, clear of it and of the QR.
                draw(txt("studioName"), script, 26 if landscape else 30, page_w * 0.63, foot_y + 4, ink, "center")
            qr_block(page_w - margin - 76, 94 if landscape else 114)
        copyright_line(48 if landscape else 56)

    pdf.showPage()
    pdf.save()
    return output.getvalue()


def export_certificate_pdf(cfg):
    if str(cfg.get("template", "classic")) in _CERT_NEW_TEMPLATES:
        return _export_certificate_reference(cfg, str(cfg.get("template")))
    _register_fonts()
    paper = str(cfg.get("paperSize", "A4")).upper()
    landscape = str(cfg.get("orientation", "landscape")) == "landscape"
    page_w, page_h = (841.89, 595.27) if paper == "A4" and landscape else (595.27, 841.89) if paper == "A4" else (792.0, 612.0) if landscape else (612.0, 792.0)
    template = str(cfg.get("template", "classic"))
    align, kicker_spacing, title_size, ornament, paper_bg, ink, muted, accent = _CERT_TEMPLATES.get(template, _CERT_TEMPLATES["classic"])
    # The gold accent follows the same toggle as the on-screen preview
    # (blackAccent in the studio config): off means the template ink
    # takes the accent's place everywhere gold would appear.
    gold = accent if cfg.get("blackAccent", True) else ink
    dark = template == "noir"
    border = str(cfg.get("border", "double"))
    margin = 44.0 if landscape else 54.0
    inner_w = page_w - margin * 2

    output = BytesIO()
    pdf = pdf_canvas.Canvas(output, pageCompression=1)
    pdf.setPageSize((page_w, page_h))
    pdf.setFillColor(HexColor(paper_bg))
    pdf.rect(0, 0, page_w, page_h, fill=1, stroke=0)

    # -- frame ------------------------------------------------------------
    frame = gold if border == "gold" else ink
    if border in ("single", "gold"):
        pdf.setStrokeColor(HexColor(frame))
        pdf.setLineWidth(1)
        pdf.rect(margin - 18, margin - 18, page_w - (margin - 18) * 2, page_h - (margin - 18) * 2, fill=0, stroke=1)
    elif border == "double":
        pdf.setStrokeColor(HexColor(frame))
        pdf.setLineWidth(2.2)
        pdf.rect(margin - 18, margin - 18, page_w - (margin - 18) * 2, page_h - (margin - 18) * 2, fill=0, stroke=1)
        pdf.setLineWidth(0.6)
        pdf.rect(margin - 11, margin - 11, page_w - (margin - 11) * 2, page_h - (margin - 11) * 2, fill=0, stroke=1)
    if ornament == "corners":
        pdf.setStrokeColor(HexColor(gold))
        pdf.setLineWidth(0.8)
        for cx, cy, sx, sy in ((margin, page_h - margin, 1, -1), (page_w - margin, page_h - margin, -1, -1), (margin, margin, 1, 1), (page_w - margin, margin, -1, 1)):
            pdf.line(cx, cy, cx + 26 * sx, cy)
            pdf.line(cx, cy, cx, cy + 26 * sy)
    if ornament == "top-bar":
        pdf.setFillColor(HexColor(ink))
        pdf.rect(margin, page_h - margin - 10, inner_w, 10, fill=1, stroke=0)
    if ornament == "band":
        pdf.setFillColor(HexColor(gold))
        pdf.rect(0, page_h - 64, page_w, 64, fill=1, stroke=0)
    if ornament == "diamonds":
        pdf.setFillColor(HexColor(gold))
        for dx in (page_w / 2 - 90, page_w / 2, page_w / 2 + 90):
            path = pdf.beginPath()
            path.moveTo(dx, page_h - margin - 6)
            path.lineTo(dx + 5, page_h - margin - 1)
            path.lineTo(dx, page_h - margin + 4)
            path.lineTo(dx - 5, page_h - margin - 1)
            path.close()
            pdf.drawPath(path, fill=1, stroke=0)

    y = page_h - margin - (26 if landscape else 34)
    if ornament == "band":
        y = page_h - 92
    x0 = margin if align == "left" else 0

    def text_line(text, font, size, yy, color=None, spacing=0.0, centered=None):
        use_center = align == "center" if centered is None else centered
        width = pdf.stringWidth(text, font, size) + spacing * max(0, len(text) - 1)
        x = (page_w - width) / 2 if use_center else x0
        if spacing:
            # Character spacing lives on the text object, not the canvas.
            text_obj = pdf.beginText()
            text_obj.setFont(font, size)
            text_obj.setFillColor(HexColor(color or ink))
            text_obj.setCharSpace(spacing)
            text_obj.setTextOrigin(x, yy)
            text_obj.textOut(text)
            # Tc is graphics state, not text state: it survives ET, so
            # without this reset the kicker's wide tracking would spread
            # every string drawn after it on the page (title, details,
            # verification note), overflowing their wrapped widths.
            text_obj.setCharSpace(0)
            pdf.drawText(text_obj)
        else:
            pdf.setFont(font, size)
            pdf.setFillColor(HexColor(color or ink))
            pdf.drawString(x, yy, text)
        return yy

    # -- monogram watermark ------------------------------------------------
    if ornament == "watermark":
        initial = (str(cfg.get("artist", "")).strip() or "A")[:1].upper()
        pdf.saveState()
        pdf.setFont("Times-Roman", 300)
        pdf.setFillColor(HexColor("#f0ede6" if not dark else "#221e1a"))
        pdf.drawCentredString(page_w / 2, page_h / 2 - 90, initial)
        pdf.restoreState()

    # -- kicker ------------------------------------------------------------
    kicker_color = "#f5f2eb" if ornament == "band" else gold
    text_line(str(cfg.get("headingText") or "Certificate of Authenticity").upper(), "Helvetica-Bold", 11, y, kicker_color, kicker_spacing)
    y -= 20 if landscape else 26

    # -- artwork image ------------------------------------------------------
    image_url = str(cfg.get("imageUrl") or "")
    show_image = bool(cfg.get("showImage", True)) and bool(image_url)
    if show_image:
        try:
            image = fetch_image(image_url).convert("RGB")
            max_w = inner_w if template == "gallery" else min(inner_w, 340)
            max_h = (130 if landscape else 210) if template == "gallery" else (102 if landscape else 150)
            scale = min(max_w / image.width, max_h / image.height, 1)
            iw, ih = image.width * scale, image.height * scale
            ix = (page_w - iw) / 2 if align == "center" else x0
            pdf.drawImage(ImageReader(image), ix, y - ih, iw, ih, mask="auto")
            y -= ih + (16 if landscape else 22)
        except Exception:
            pass

    # -- title + artist ------------------------------------------------------
    title_size = 25 if landscape else title_size
    for line in _wrap(cfg.get("title") or "Untitled", "Times-Bold", title_size, inner_w, pdf):
        text_line(line, "Times-Bold", title_size, y)
        y -= title_size + 6
    y -= 2
    text_line(str(cfg.get("artist", "")), "Helvetica", 13, y, muted)
    y -= 26 if landscape else 34

    # -- details --------------------------------------------------------------
    edition_n = str(cfg.get("editionNumber", "1") or "1").strip()
    edition_size = str(cfg.get("editionSize", "1") or "1").strip()
    edition = f"{edition_n} / 1 — unique work" if edition_size == "1" else f"No. {edition_n} of {edition_size}"
    rows = [
        (str(cfg.get("labelMedium") or "Medium"), str(cfg.get("medium") or "—")),
        (str(cfg.get("labelDimensions") or "Dimensions"), str(cfg.get("dimensions") or "—")),
        (str(cfg.get("labelYear") or "Year"), str(cfg.get("year") or "—")),
        (str(cfg.get("labelEdition") or "Edition"), str(cfg.get("editionText") or edition)),
        (str(cfg.get("labelCertId") or "Certificate ID"), str(cfg.get("certificateId") or "—")),
    ]
    pdf.setStrokeColor(HexColor(gold if ornament != "thin-rule" else ink))
    pdf.setLineWidth(0.7)
    if align == "center":
        pdf.line(page_w / 2 - 60, y + 12, page_w / 2 + 60, y + 12)
    if landscape:
        # Two columns: a single stacked column overflows the short
        # landscape page and collides with the signature block.
        col_w = inner_w / 2
        for i, (label, value) in enumerate(rows):
            cx = margin + (i % 2) * col_w + col_w / 2
            ry = y - (i // 2) * 30
            pdf.setFont("Helvetica-Bold", 9)
            pdf.setFillColor(HexColor(muted))
            pdf.drawCentredString(cx, ry, label.upper())
            pdf.setFont("Helvetica", 11)
            pdf.setFillColor(HexColor(ink))
            pdf.drawCentredString(cx, ry - 15, value)
        y -= ((len(rows) + 1) // 2) * 30
        rows = []
    for label, value in rows:
        pdf.setFont("Helvetica-Bold", 9)
        pdf.setFillColor(HexColor(muted))
        if align == "center":
            label_width = pdf.stringWidth(label.upper(), "Helvetica-Bold", 9)
            pdf.drawString((page_w - label_width) / 2, y, label.upper())
        else:
            pdf.drawString(x0, y, label.upper())
        pdf.setFont("Helvetica", 11)
        pdf.setFillColor(HexColor(ink))
        if align == "center":
            value_width = pdf.stringWidth(value, "Helvetica", 11)
            pdf.drawString((page_w - value_width) / 2, y - 15, value)
            y -= 32
        else:
            pdf.drawString(x0, y - 15, value)
            y -= 32
        if ornament == "ruled":
            pdf.setStrokeColor(HexColor("#d8d2c4"))
            pdf.setLineWidth(0.5)
            pdf.line(x0, y + 6, x0 + inner_w, y + 6)

    # -- certification paragraph ----------------------------------------------
    y -= 4 if landscape else 8
    issue = str(cfg.get("issueDate") or "")
    try:
        from datetime import date as _date

        parts = issue.split("-")
        pretty = _date(int(parts[0]), int(parts[1]), int(parts[2])).strftime("%d %B %Y") if len(parts) == 3 else issue
    except Exception:
        pretty = issue
    _place = str(cfg.get("place") or "").strip()
    statement = str(cfg.get("statementText") or "").strip() or (
        f"This document certifies that the work described above is an original work by "
        f"{cfg.get('artist', '')}, issued {f'in {_place} ' if _place else ''}on {pretty}."
    )
    for line in _wrap(statement, "Helvetica", 11, inner_w, pdf):
        text_line(line, "Helvetica", 11, y)
        y -= 15 if landscape else 17

    # -- signature + stamp -----------------------------------------------------
    y = max(y - (10 if landscape else 14), 158 if landscape else 150)
    sig = str(cfg.get("signatureText") or "")
    if sig:
        text_line(sig, "Times-Italic", 22, y)
        y -= 8
    pdf.setStrokeColor(HexColor(ink))
    pdf.setLineWidth(0.7)
    sig_w = inner_w / 2 - 30
    sx = (page_w - sig_w) / 2 if align == "center" else x0
    pdf.line(sx, y, sx + sig_w, y)
    y -= 16
    text_line(f"{cfg.get('signatureName', '')} — Artist", "Helvetica", 10, y, muted)
    y -= 14
    text_line(f"{_place} — {pretty}" if _place else pretty, "Helvetica", 10, y, muted)
    if ornament == "ruled":
        pdf.setStrokeColor(HexColor(ink))
        pdf.setLineWidth(1)
        pdf.rect(page_w - margin - 110, 118, 110, 52, fill=0, stroke=1)
        pdf.setFont("Helvetica-Bold", 11)
        pdf.setFillColor(HexColor(ink))
        pdf.drawCentredString(page_w - margin - 55, 142, "ORIGINAL")

    # -- verification note + QR --------------------------------------------------
    # The note always starts at the page margin (never at x = 0, which
    # clipped it on centred templates) and wraps inside the space left
    # of the QR code, so no line runs under the code or past the edge.
    qr_size = 76 if landscape else 84
    qr_gap = 16
    note_x = margin
    note_w = inner_w - qr_size - qr_gap
    note = str(cfg.get("verificationNote") or "")
    note_lines = _wrap(note, "Helvetica", 8.5, note_w, pdf)
    ny = 100 if landscape else 108
    for line in note_lines[:4]:
        pdf.setFont("Helvetica", 8.5)
        pdf.setFillColor(HexColor(muted))
        pdf.drawString(note_x, ny, line)
        ny -= 12
    pdf.setFont("Helvetica-Bold", 8.5)
    pdf.setFillColor(HexColor(ink))
    pdf.drawString(note_x, ny, f"{cfg.get('labelCertId') or 'Certificate ID'}: {cfg.get('certificateId', '')}")

    # QR code: it points to the public verification page for this
    # certificate (/verify?id=…), when the client sends its verifyUrl
    # (see the Certificate Studio download). Without it (older clients),
    # fall back to the text payload as before.
    verify_url = str(cfg.get("verifyUrl") or "").strip()
    payload = verify_url or (
        f"Certificate of Authenticity {cfg.get('certificateId', '')}\n"
        f"\"{cfg.get('title', '')}\" by {cfg.get('artist', '')}, {cfg.get('year', '')}\n"
        f"{cfg.get('medium', '')}, {cfg.get('dimensions', '')}\n"
        f"Edition {edition}\nVerify this certificate ID against the artist's records."
    )
    try:
        import qrcode as qr_lib

        qr = qr_lib.QRCode(border=1)
        qr.add_data(payload)
        qr.make()
        qr_img = qr.make_image(fill_color="black", back_color="white").convert("RGB")
        # The QR block sits clear of the bottom frame (frame edge at
        # margin - 18): code from y 60, caption baseline at 52, so the
        # caption is never cut off at the bottom of the page.
        qr_x = page_w - margin - qr_size
        qr_y = 54 if landscape else 60
        pdf.drawImage(ImageReader(qr_img), qr_x, qr_y, qr_size, qr_size, mask="auto")
        pdf.setFont("Helvetica", 8)
        pdf.setFillColor(HexColor(muted))
        pdf.drawCentredString(qr_x + qr_size / 2, qr_y - 8, str(cfg.get("qrCaption") or "Scan to verify"))
    except Exception:
        pass

    pdf.showPage()
    pdf.save()
    return output.getvalue()


@app.post("/api/atelier/export/certificate")
async def export_certificate(request: Request):
    user_id = verify_session(request)
    if not user_id:
        return JSONResponse({"detail": "Connectez-vous pour exporter."}, status_code=401)
    try:
        cfg = await request.json()
    except Exception:
        return JSONResponse({"detail": "Document invalide."}, status_code=422)
    if not isinstance(cfg, dict) or not str(cfg.get("title") or "").strip():
        return JSONResponse({"detail": "Le certificat doit avoir un titre."}, status_code=422)
    try:
        body = export_certificate_pdf(cfg)
    except (OSError, ValueError, KeyError) as error:
        return JSONResponse({"detail": f"Impossible de créer le certificat : {error}"}, status_code=422)
    name = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(cfg.get("certificateId") or "certificate")).strip("-") or "certificate"
    return Response(body, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{name}.pdf"'})


@app.post("/api/atelier/export/{format_name}")
async def export_document(format_name: str, request: Request):
    try:
        project = await request.json()
    except Exception:
        return JSONResponse({"detail": "Document invalide."}, status_code=422)
    if not isinstance(project, dict):
        return JSONResponse({"detail": "Document invalide."}, status_code=422)
    return _export(format_name, project, request)

"""Six-ink preparation for the 7.3-inch Spectra 6, in physical scan order."""
import logging
import os
import threading
from functools import lru_cache
from pathlib import Path
from time import monotonic

from PIL import Image, ImageChops

from utils.image_utils import apply_image_enhancement, change_orientation

try:
    import epaper_dithering as ep
except ImportError:
    ep = None

logger = logging.getLogger(__name__)
NAMES = ("black", "white", "yellow", "red", "blue", "green")
PURE = ((0, 0, 0), (255, 255, 255), (255, 255, 0), (255, 0, 0), (0, 0, 255), (0, 255, 0))
# E673 SATURATED_PALETTE in Pimoroni Inky 2.8.0. Keep the simulator usable without GPIO.
PIGMENTS = ((0, 0, 0), (161, 164, 165), (208, 190, 71), (156, 72, 75), (61, 59, 94), (58, 91, 70))
MODES = ("photo", "classic", "graphics")
ADVANCED = ("atkinson", "fine")


def available_modes():
    return MODES + ADVANCED if ep is not None else MODES


def _flatten(colors):
    return bytes(channel for color in colors for channel in color)


def _swatches(colors):
    swatch = Image.new("P", (1, 1))
    swatch.putpalette(_flatten(colors))
    return swatch


@lru_cache(maxsize=2)
def _thresholds(size):
    """Tile a Bayer matrix at native resolution so small type stays stable."""
    width, height = size
    matrix = [[0]]
    for _ in range(3):
        n = len(matrix)
        quadrants = ((0, 2), (3, 1))
        matrix = [[4 * matrix[y % n][x % n] + quadrants[y // n][x // n]
                   for x in range(n * 2)] for y in range(n * 2)]
    rows = [(bytes(4 * rank + 2 for rank in row) * ((width + 7) // 8))[:width] for row in matrix]
    return Image.frombytes("L", size, b"".join(rows[y % 8] for y in range(height)))


def _neutral_type(image, result):
    # Even a pure RGB palette can diffuse a chromatic error into neutral areas.
    red, green, blue = image.split()
    light = ImageChops.lighter(ImageChops.lighter(red, green), blue)
    dark = ImageChops.darker(ImageChops.darker(red, green), blue)
    neutral = ImageChops.subtract(light, dark).point([255] * 5 + [0] * 251)
    above = ImageChops.subtract(image.convert("L"), _thresholds(image.size))
    indices = above.point([0] + [1] * 255)
    result.paste(Image.frombytes("P", image.size, indices.tobytes()), mask=neutral)


def _palette():
    if ep is None:
        return None, "driver"
    path = os.getenv("INKYGALLERY_PALETTE_PATH")
    if path:
        # The offline comparison tool exports OpenDisplay JSON. Ink order may vary.
        try:
            source = ep.Palette.load(Path(path))
            entries = {e.name: e for e in source.entries}
            if len(source) != 6 or set(entries) != set(NAMES):
                raise ValueError("Expected six named E673 inks")
            ordered = [entries[name] for name in NAMES]
            if any(e.nominal != rgb for e, rgb in zip(ordered, PURE)):
                raise ValueError("Unexpected nominal ink codes")
            return ep.Palette(ordered, measured=source.measured), "custom"
        except (OSError, ValueError, TypeError, RuntimeError) as exc:
            logger.warning("Using driver colours. Could not load custom palette: %s", exc)
    return ep.Palette.from_srgb(list(zip(PIGMENTS, NAMES, PURE))), "driver"


class SpectraRenderer:
    """Cache a few completed, immutable-by-convention images in memory per service."""

    def __init__(self):
        self.palette, self.profile = _palette()
        self.preview_colors = self.palette.preview_rgb() if self.palette else [
            tuple(min(255, round(channel * 255 / white)) for channel, white in zip(rgb, PIGMENTS[1]))
            for rgb in PIGMENTS
        ]
        # Packed RGB input and indexed output cost about 1.5 MiB per entry at 800 x 480.
        self._cached = lru_cache(maxsize=4)(self._render)
        self._lock = threading.Lock()
        self.last_compute = None

    def prepare(self, fitted, settings):
        opts = settings["image_settings"]
        mode = opts.get("dither_mode", "photo")
        if mode not in available_modes():
            raise RuntimeError(f"Rendering mode '{mode}' is unavailable. Select Photo or install the photos extra.")
        if fitted.mode != "RGB":
            fitted = fitted.convert("RGB")
        # A preview and a slideshow change may request the same expensive frame.
        # Serialise preparation only. The panel can refresh independently.
        with self._lock:
            return self._cached(
                fitted.size, fitted.tobytes(), settings["orientation"], settings.get("inverted_image", False),
                mode, *(float(opts.get(k, 1.0)) for k in ("brightness", "contrast", "saturation", "sharpness")),
                float(opts.get("inky_saturation", 0.5)),
            )

    def cache_info(self):
        return self._cached.cache_info()._asdict()

    def _render(self, size, pixels, orientation, inverted, mode, brightness, contrast, saturation, sharpness, ink):
        start = monotonic()
        image = change_orientation(Image.frombytes("RGB", size, pixels), orientation, inverted)
        image = apply_image_enhancement(image, dict(brightness=brightness, contrast=contrast,
                                                    saturation=saturation, sharpness=sharpness))
        enhanced = monotonic()
        result = self.quantize(image, mode, ink)
        self.last_compute = {"mode": mode, "rotate_enhance_ms": round((enhanced - start) * 1000),
                             "quantize_ms": round((monotonic() - enhanced) * 1000)}
        return result

    def quantize(self, image, mode, ink):
        # Preserve the native six-colour PNGs exported by the comparison tool.
        colors = image.getcolors(maxcolors=6)
        if colors and {rgb for _, rgb in colors} == set(PURE):
            result = image.quantize(palette=_swatches(PURE), dither=Image.Dither.NONE)
        elif mode in ADVANCED:
            options = ep.DitherOptions(mode="burkes" if mode == "fine" else "atkinson", dbs=mode == "fine")
            result = ep.dither_image(image, self.palette, options)
        else:
            if mode == "graphics":
                ink = 0.0
            colors = [tuple(int(m * ink + p * (1 - ink)) for m, p in zip(measured, pure))
                      for measured, pure in zip(PIGMENTS, PURE)]
            if mode == "photo":
                # Fit highlights to the palette's white before Floyd–Steinberg diffusion.
                image = image.point([round(v * white / 255) for white in colors[1] for v in range(256)])
            result = image.quantize(palette=_swatches(colors), dither=Image.Dither.FLOYDSTEINBERG)
            if mode == "graphics":
                _neutral_type(image, result)

        if result.mode != "P" or result.getextrema()[1] >= 6:
            raise RuntimeError("Invalid six-ink result")
        # E673 recognises precisely six distinct pure RGB entries as pre-dithered.
        # Its public set_image() maps these to the panel's non-contiguous wire codes.
        result.putpalette(_flatten(PURE))
        return result

    def preview(self, ink_image, orientation, inverted):
        preview = ink_image.copy()
        preview.putpalette(_flatten(self.preview_colors))
        if inverted:
            preview = preview.transpose(Image.Transpose.ROTATE_180)
        if orientation == "vertical":
            preview = preview.transpose(Image.Transpose.ROTATE_270)
        return preview

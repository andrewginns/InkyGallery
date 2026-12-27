import threading
from functools import lru_cache
from time import monotonic

from PIL import Image, ImageColor, ImageOps

from utils.photo import load_for_display
from utils.image_utils import compute_image_hash, pad_image_blur


class DisplayService:
    def __init__(self, media_store, assets_repo, device_settings_service, display_manager):
        self.media_store = media_store
        self.assets_repo = assets_repo
        self.device_settings_service = device_settings_service
        self.display_manager = display_manager
        self._decode_lock = threading.Lock()
        self._cached_fit = lru_cache(maxsize=3)(self._load_fitted)
        self.last_fit_ms = None

    def get_display_dimensions(self) -> tuple[int, int]:
        width, height = self.device_settings_service.get_resolution()
        orientation = self.device_settings_service.get_setting("orientation", "horizontal")
        return (width, height) if orientation == "horizontal" else (height, width)

    def _fitted(self, asset_id, fit_mode, background_mode, background_color):
        asset = self.assets_repo.get_asset(asset_id)
        if not asset:
            raise ValueError(f"Asset '{asset_id}' does not exist")

        original_path = self.media_store.original_path(asset_id, asset["filename_stored"])
        # Direct JPEG decoding avoids another lossy generation. HEIF uploads
        # already have a lossless working copy. Older assets lack source bytes.
        source = original_path.with_name("source")
        if original_path.suffix.lower() in (".jpg", ".jpeg", ".webp", ".avif") and source.is_file():
            original_path = source
        profile = self.assets_repo.get_crop_profile(asset_id) if fit_mode == "cover" else None
        crop = tuple((key, profile[key]) for key in ("crop_x", "crop_y", "crop_width", "crop_height")) if profile else ()
        try:
            stat = original_path.stat()
            revision = (asset["checksum_sha256"], stat.st_mtime_ns, stat.st_size)
            with self._decode_lock:
                return self._cached_fit(original_path, revision, self.get_display_dimensions(), crop,
                                        fit_mode, background_mode, background_color)
        except (OSError, Image.DecompressionBombError) as exc:
            raise RuntimeError("Failed to read the selected photo") from exc

    def _load_fitted(self, path, revision, dimensions, crop, fit_mode, background_mode, background_color):
        matte = background_color if background_mode == "solid" and background_color else "#ffffff"
        profile = dict(crop)
        with load_for_display(path, dimensions, profile, matte) as image:
            return self._apply_render_mode(image, dimensions, fit_mode, background_mode, background_color, profile)

    def simulate(self, settings, asset_id, fit_mode="cover", background_mode="blur", background_color=None):
        if not self.display_manager.can_simulate:
            raise RuntimeError("Six-ink preview requires a 7.3-inch Spectra 6 display")
        image = self._fitted(asset_id, fit_mode, background_mode, background_color)
        renderer = self.display_manager.renderer
        frame = renderer.prepare(image, settings)
        return renderer.preview(frame, settings["orientation"], settings["inverted_image"])

    def cache_info(self):
        return self._cached_fit.cache_info()._asdict()

    def render_asset(self, asset_id: str, fit_mode="cover", background_mode="blur", background_color=None, *, force=False):
        started = monotonic()
        image = self._fitted(asset_id, fit_mode, background_mode, background_color)
        self.last_fit_ms = round((monotonic() - started) * 1000)
        display = self.display_manager.display_image
        final_image = display(image, force=True) if force else display(image)
        return {
            "asset_id": asset_id,
            "image_hash": compute_image_hash(final_image),
            "current_image_path": str(self.media_store.current_image_path),
        }

    def _apply_render_mode(self, image, dimensions, fit_mode, background_mode, background_color, crop_profile=None):
        if fit_mode == "cover":
            if crop_profile:
                image = self._apply_saved_crop(image, crop_profile)
            return ImageOps.fit(image, dimensions, method=Image.Resampling.LANCZOS)
        if fit_mode != "contain":
            raise ValueError("fit_mode must be one of: cover, contain")

        if background_mode == "blur":
            return pad_image_blur(image, dimensions)
        if background_mode == "solid":
            color = ImageColor.getcolor(background_color or "#ffffff", "RGB")
            return ImageOps.pad(image, dimensions, color=color, method=Image.Resampling.LANCZOS)
        if background_mode == "none":
            return ImageOps.pad(image, dimensions, color=(255, 255, 255), method=Image.Resampling.LANCZOS)
        raise ValueError("background_mode must be one of: blur, solid, none")

    def _apply_saved_crop(self, image: Image.Image, crop_profile: dict):
        width, height = image.size
        left = max(0, min(width - 1, round(float(crop_profile["crop_x"]) * width)))
        top = max(0, min(height - 1, round(float(crop_profile["crop_y"]) * height)))
        right = max(left + 1, min(width, round((float(crop_profile["crop_x"]) + float(crop_profile["crop_width"])) * width)))
        bottom = max(top + 1, min(height, round((float(crop_profile["crop_y"]) + float(crop_profile["crop_height"])) * height)))
        return image.crop((left, top, right, bottom))

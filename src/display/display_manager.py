import io
import logging
from time import monotonic

from display.inky_display import InkyDisplay
from display.spectra import SpectraRenderer, available_modes
from utils.atomic import atomic_write
from utils.image_utils import apply_image_enhancement, change_orientation


logger = logging.getLogger(__name__)


class DisplayManager:
    def __init__(self, device_settings_service, current_image_path):
        self.device_settings_service = device_settings_service
        self.current_image_path = current_image_path
        self.display = InkyDisplay(device_settings_service)
        self.renderer = SpectraRenderer()
        self.last_render = None

    @property
    def can_simulate(self):
        return self.display.spectra6 or not self.display.hardware_enabled

    def display_image(self, image, *, force=False):
        settings = self.device_settings_service.get_settings()
        opts = settings["image_settings"]
        start = monotonic()
        if self.can_simulate:
            frame = self.renderer.prepare(image, settings)
            current = self.renderer.preview(frame, "horizontal", False)
            mode = opts.get("dither_mode", "photo")
        else:
            rotated = change_orientation(image, settings["orientation"], settings["inverted_image"])
            frame = current = apply_image_enhancement(rotated, opts)
            mode = "driver"
        prepared = monotonic()
        display_result = self.display.display_image(
            frame, image_settings={**opts, "force": force, "orientation": settings["orientation"],
                                   "inverted_image": settings["inverted_image"]},
        )
        if not display_result.get("success"):
            raise RuntimeError(display_result.get("reason") or "Failed to update the Inky display")

        finished = monotonic()
        if self.display.last_action != "unchanged" or not self.current_image_path.exists():
            output = io.BytesIO()
            current.save(output, format="PNG", compress_level=2)
            try:
                atomic_write(self.current_image_path, output.getvalue())
            except OSError as exc:
                # Hardware already changed. Keep a retry from skipping the preview write.
                self.display.invalidate()
                raise RuntimeError("Could not save current preview") from exc
        self.last_render = {
            "mode": mode, "prepare_ms": round((prepared - start) * 1000),
            "display_ms": round((finished - prepared) * 1000),
            "hardware_updated": display_result["hardware_updated"],
        }
        logger.info("Display result: %s", self.last_render)
        return current

    def get_status(self):
        status = self.display.get_status()
        status.update({
            "current_image_path": str(self.current_image_path),
            "current_image_exists": self.current_image_path.exists(),
            "dither_modes": list(available_modes()) if self.can_simulate else [],
            "palette": self.renderer.profile if self.can_simulate else None,
            "last_render": self.last_render,
            "render_cache": self.renderer.cache_info(),
        })
        return status

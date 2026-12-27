"""The only writer to the physical display. Never persist the in-memory write guard."""
import hashlib
import logging
import os
import subprocess
import threading
import time
import warnings
from importlib import metadata
from pathlib import Path

from display.abstract_display import AbstractDisplay
from utils.paths import PROJECT_ROOT

logger = logging.getLogger(__name__)


def _version(package):
    try:
        return metadata.version(package)
    except metadata.PackageNotFoundError:
        return None


def _revision():
    try:
        return subprocess.check_output(
            ["git", "-C", str(PROJECT_ROOT), "rev-parse", "HEAD"],
            stderr=subprocess.DEVNULL, text=True, timeout=3,
        ).strip()
    except (OSError, subprocess.SubprocessError):
        return None


def _pi_model():
    try:
        return Path("/proc/device-tree/model").read_text().strip("\x00\n")
    except OSError:
        return None


class InkyDisplay(AbstractDisplay):
    def __init__(self, device_config):
        self._writer = threading.Lock()
        self.versions = {
            "app_revision": _revision(), "pi_model": _pi_model(),
            "driver_version": _version("inky"), "dithering_version": _version("epaper-dithering"),
            "pillow_version": _version("pillow"),
        }
        self.writing = False
        self.writes = 0
        self.skips = 0
        self.last_action = None
        self.last_refresh_ms = None
        super().__init__(device_config)

    def initialize_display(self):
        self.hardware_enabled = os.getenv("INKY_SKIP_HARDWARE", "0") != "1"
        self.hardware_ready = False
        self.init_error = self.detected_model = self.detected_resolution = None
        self.driver_module = self.variant = self.inky_display = self._last_write = None
        if not self.hardware_enabled:
            return
        try:
            from inky.auto import auto

            device = auto()
            device.set_border(device.BLACK)
            self.detected_model = type(device).__name__
            self.driver_module = type(device).__module__
            self.detected_resolution = [int(device.width), int(device.height)]
            self.variant = getattr(getattr(device, "eeprom", None), "display_variant", None)
            self.inky_display = device
            self.hardware_ready = True
            logger.info("Display ready: %s, variant %s, %s", self.driver_module, self.variant, self.versions)
        except Exception as exc:
            self.init_error = str(exc)
            logger.exception("Failed to initialize Inky hardware")
            return
        if not self.device_config.get_config("resolution"):
            self.device_config.update_value("resolution", self.detected_resolution, write=True)

    @property
    def spectra6(self):
        return (self.driver_module == "inky.inky_e673" and self.variant in (22, 26)
                and self.detected_resolution == [800, 480])

    def invalidate(self):
        with self._writer:
            self._last_write = None

    def display_image(self, image, image_settings=None):
        if image is None:
            raise ValueError("No image provided")
        if not self.hardware_enabled:
            return {"success": True, "hardware_updated": False, "reason": None}

        with self._writer:
            if not self.hardware_ready or self.inky_display is None:
                self.initialize_display()
            if not self.hardware_ready:
                return {"success": False, "hardware_updated": False, "reason": self.init_error}
            device = self.inky_display
            opts = image_settings or {}
            try:
                # Only fully resolved panel pixels can be compared safely.
                key = None
                if self.spectra6 and image.mode == "P":
                    key = (hashlib.sha256(image.tobytes()).digest(), image.size, self.variant,
                           opts.get("orientation"), opts.get("inverted_image"),
                           device.border_colour, device.speed)
                if key is not None and key == self._last_write and not opts.get("force"):
                    self.skips += 1
                    self.last_action = "unchanged"
                    logger.info("Unchanged ink frame, skipped refresh")
                    return {"success": True, "hardware_updated": False, "reason": None}

                self.writing = True
                self._last_write = None
                device.set_image(image, saturation=opts.get("inky_saturation", 0.5))
                started = time.monotonic()
                # Let show() finish powering down even if BUSY times out.
                with warnings.catch_warnings(record=True) as caught:
                    warnings.filterwarnings("always", message="Busy Wait: Timed out.*")
                    device.show()
                elapsed = round((time.monotonic() - started) * 1000)
                for warning in caught:
                    if "Busy Wait: Timed out" in str(warning.message):
                        raise TimeoutError(str(warning.message))
                    logger.warning("Driver warning: %s", warning.message)
                self._last_write = key
                self.last_action = "refreshed"
                self.last_refresh_ms = elapsed
                self.writes += 1
                self.init_error = None
                logger.info("Inky refresh complete in %d ms", elapsed)
                return {"success": True, "hardware_updated": True, "reason": None}
            except Exception as exc:
                self._last_write = None
                self.init_error = str(exc)
                self.hardware_ready = False
                self.last_action = "failed"
                logger.exception("Failed while updating the Inky display")
                return {"success": False, "hardware_updated": False, "reason": self.init_error}
            finally:
                self.writing = False

    def get_status(self):
        return {
            "display_type": "inky", "hardware_enabled": self.hardware_enabled,
            "hardware_ready": self.hardware_ready, "detected_model": self.detected_model,
            "detected_resolution": self.detected_resolution, "init_error": self.init_error,
            "driver_module": self.driver_module, "eeprom_variant": self.variant,
            "refresh_speed": next(
                (name for name in ("NORMAL", "MEDIUM", "FAST")
                 if getattr(self.inky_display, name, None) == self.inky_display.speed), None
            ) if self.spectra6 else None,
            "refreshing": self.writing, "last_refresh_ms": self.last_refresh_ms,
            "last_action": self.last_action, "refreshes": self.writes, "skipped": self.skips,
            **self.versions,
        }

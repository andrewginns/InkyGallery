"""Memory-bounded local photo decoding and colour management for Gallery."""
import io
import logging
import math

from PIL import Image, ImageOps

logger = logging.getLogger(__name__)


def normalize_photo(image):
    """Operate on a newly opened image. Preserve alpha until the matte is known."""
    ImageOps.exif_transpose(image, in_place=True)
    profile = image.info.get("icc_profile")
    if image.mode in ("P", "PA", "LA") or "transparency" in image.info:
        image = image.convert("RGBA" if "transparency" in image.info or "A" in image.getbands() else "RGB")
    if profile:
        try:
            from PIL import ImageCms
            source = ImageCms.ImageCmsProfile(io.BytesIO(profile))
            target = ImageCms.createProfile("sRGB")
            output = "RGBA" if "A" in image.getbands() else "RGB"
            image = ImageCms.profileToProfile(image, source, target, outputMode=output)
        except (ImportError, OSError, ValueError, TypeError) as exc:
            logger.warning("Could not read embedded profile, using RGB defaults: %s", exc)
        except ImageCms.PyCMSError as exc:
            logger.warning("Unsupported colour transform, using RGB defaults: %s", exc)
    if image.mode not in ("RGB", "RGBA"):
        image = image.convert("RGB")
    # The private source retains metadata. The browser copy is normalised sRGB.
    image.info.clear()
    return image


def load_for_display(path, dimensions, crop_profile=None, matte="#ffffff"):
    with Image.open(path) as original:
        if original.format == "JPEG":
            width, height = dimensions
            if crop_profile:
                width = math.ceil(width / float(crop_profile["crop_width"]))
                height = math.ceil(height / float(crop_profile["crop_height"]))
            if original.getexif().get(274) in (5, 6, 7, 8):
                width, height = height, width
            # JPEG draft chooses a decoder reduction (1, 2, 4 or 8). Leave
            # two source pixels per output pixel, including inside a saved crop.
            original.draft(None, (min(original.width, 2 * width), min(original.height, 2 * height)))
        image = normalize_photo(original)
        if image.mode == "RGBA":
            flat = Image.new("RGB", image.size, matte)
            flat.paste(image, mask=image.getchannel("A"))
            return flat
        # Image.open's context manager closes the file, leaving loaded pixels valid.
        image.load()
        return image

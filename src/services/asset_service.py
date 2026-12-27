import hashlib
import io
import math
import mimetypes
import os
import tempfile
import threading
import uuid
import warnings
from pathlib import Path

from PIL import Image, UnidentifiedImageError

from utils.photo import normalize_photo
from utils.timestamps import utcnow_iso


class AssetService:
    ALLOWED_EXTENSIONS = {"png", "jpg", "jpeg", "gif", "webp", "avif", "heif", "heic"}
    MAX_UPLOAD_BYTES = 20 * 1024 * 1024
    MAX_IMAGE_PIXELS = 32_000_000

    def __init__(self, assets_repo, queue_repo, media_store, device_settings_service):
        self.assets_repo = assets_repo
        self.queue_repo = queue_repo
        self.media_store = media_store
        self.device_settings_service = device_settings_service
        self._upload_lock = threading.Lock()

    def ingest_uploads(self, files, duplicate_policy="reject", auto_add_to_queue=False):
        # One decoded original at a time, including across simultaneous uploads.
        # Validate the entire batch before writing any library or queue records.
        with self._upload_lock, tempfile.TemporaryDirectory(dir=self.media_store.originals_dir) as tmp:
            return self._ingest_batch(files, duplicate_policy, auto_add_to_queue, Path(tmp))

    def _ingest_batch(self, files, duplicate_policy, auto_add_to_queue, staging):
        prepared_uploads, duplicates = self._prepare_uploads(
            files,
            staging,
            duplicate_policy=duplicate_policy,
            auto_add_to_queue=auto_add_to_queue,
        )

        published = []
        try:
            # Validate and encode outside the transaction. Commit the entire
            # batch, including thumbnails and queue changes, in one SQLite sync.
            with self.assets_repo.database.connection(write=True):
                created = []
                for item in prepared_uploads:
                    now = utcnow_iso()
                    if item["kind"] == "reuse_existing":
                        asset_id = item["asset"]["id"]
                    else:
                        asset_id = item["asset_id"]
                        (staging / asset_id).rename(self.media_store.original_dir(asset_id))
                        published.append(asset_id)
                        self.assets_repo.create_asset({
                            "id": asset_id,
                            "filename_original": item["filename_original"],
                            "filename_stored": item["stored_name"],
                            "mime_type": item["stored_mime_type"],
                            "extension": item["stored_extension"],
                            "checksum_sha256": item["checksum_sha256"],
                            "width": item["size"][0],
                            "height": item["size"][1],
                            "file_size_bytes": item["file_size_bytes"],
                            "favorite": False,
                            "caption": None,
                            "source_type": "upload",
                            "created_at": now,
                            "updated_at": now,
                            "deleted_at": None,
                        })
                        for kind, name, size, data in item["thumbnails"]:
                            self._create_thumbnail(asset_id, kind, name, size, data)
                    if item["auto_add_to_queue"]:
                        self.queue_repo.append_item({
                            "id": uuid.uuid4().hex,
                            "asset_id": asset_id,
                            "enabled": True,
                            "timeout_seconds_override": None,
                            "fit_mode": "cover",
                            "background_mode": "blur",
                            "background_color": None,
                            "created_at": now,
                            "updated_at": now,
                        })
                    created.append(self.serialize_asset(asset_id))
        except Exception:
            for asset_id in published:
                self.media_store.delete_asset_files(asset_id)
            raise
        return {"created": created, "duplicates": duplicates}

    def _create_thumbnail(self, asset_id, kind, filename, size, data):
        path = self.media_store.save_variant_bytes(asset_id, filename, data)
        self.assets_repo.create_variant(
            {
                "id": uuid.uuid4().hex,
                "asset_id": asset_id,
                "kind": kind,
                "path": str(path),
                "width": size[0],
                "height": size[1],
                "created_at": utcnow_iso(),
            }
        )

    def list_assets(self, q=None, sort="uploaded_newest", favorite=None, limit=50, cursor=0):
        with self.assets_repo.database.connection() as conn:
            if not conn.in_transaction:
                conn.execute("BEGIN")
            items, next_cursor = self.assets_repo.list_assets(q=q, sort=sort, favorite=favorite, limit=limit, cursor=cursor)
            thumbs, crops = self.assets_repo.page_metadata(items)
        return {
            "items": [self._serialize_asset(a, thumbs.get(a["id"], ()), crops.get(a["id"])) for a in items],
            "next_cursor": next_cursor,
        }

    def serialize_asset(self, asset_id: str):
        asset = self.assets_repo.get_asset(asset_id)
        if not asset:
            return None
        variants = self.assets_repo.list_variants(asset_id)
        thumbnails = {variant["kind"]: variant for variant in variants}
        crop_profile = self.assets_repo.get_crop_profile(asset_id)
        return self._serialize_asset(asset, thumbnails, crop_profile)

    def _serialize_asset(self, asset, thumbnails, crop_profile):
        asset_id = asset["id"]
        source_extension = os.path.splitext(asset["filename_original"])[1].replace(".", "").lower()
        stored_extension = os.path.splitext(asset["filename_stored"])[1].replace(".", "").lower()
        stored_mime_type = mimetypes.guess_type(asset["filename_stored"])[0] or asset["mime_type"]
        source_mime_type = mimetypes.guess_type(asset["filename_original"])[0] or stored_mime_type
        return {
            "id": asset["id"],
            "filename_original": asset["filename_original"],
            "mime_type": stored_mime_type,
            "extension": stored_extension or asset["extension"],
            "source_mime_type": source_mime_type,
            "source_extension": source_extension or asset["extension"],
            "width": asset["width"],
            "height": asset["height"],
            "file_size_bytes": asset["file_size_bytes"],
            "favorite": bool(asset["favorite"]),
            "caption": asset["caption"],
            "created_at": asset["created_at"],
            "updated_at": asset["updated_at"],
            "thumbnail_url": f"/api/assets/{asset_id}/thumbnail?size=sm" if "thumbnail_sm" in thumbnails else None,
            "thumbnail_url_md": f"/api/assets/{asset_id}/thumbnail?size=md" if "thumbnail_md" in thumbnails else None,
            "original_url": f"/api/assets/{asset_id}/file",
            "thumbnail_urls": {
                "sm": f"/api/assets/{asset_id}/thumbnail?size=sm" if "thumbnail_sm" in thumbnails else None,
                "md": f"/api/assets/{asset_id}/thumbnail?size=md" if "thumbnail_md" in thumbnails else None,
            },
            "file_url": f"/api/assets/{asset_id}/file",
            "crop_profile": self._serialize_crop_profile(crop_profile),
        }

    def _prepare_uploads(self, files, staging, duplicate_policy="reject", auto_add_to_queue=False):
        prepared_uploads = []
        duplicates = []
        batch_checksum_map: dict[str, dict] = {}

        for file in files:
            filename = file.filename or ""
            extension = os.path.splitext(filename)[1].replace(".", "").lower()
            if not filename or extension not in self.ALLOWED_EXTENSIONS:
                raise ValueError(f"Unsupported file type for '{filename or 'upload'}'")

            payload = self._read_limited_upload(file)
            if not payload:
                raise ValueError(f"Uploaded file '{filename}' is empty")

            checksum = hashlib.sha256(payload).hexdigest()
            batch_existing = batch_checksum_map.get(checksum)
            persisted_existing = self.assets_repo.get_asset_by_checksum(checksum)
            duplicate_target = persisted_existing or batch_existing
            if duplicate_target:
                if duplicate_policy == "reject":
                    raise ValueError(f"Duplicate asset detected for '{filename}'")
                duplicates.append(
                    {
                        "filename_original": filename,
                        "existing_asset_id": duplicate_target["id"],
                        "action": "reuse_existing" if duplicate_policy == "reuse_existing" else "keep_both",
                    }
                )
                if duplicate_policy == "reuse_existing":
                    prepared_uploads.append(
                        {
                            "kind": "reuse_existing",
                            "asset": duplicate_target,
                            "auto_add_to_queue": auto_add_to_queue,
                        }
                    )
                    continue

            asset_id = uuid.uuid4().hex
            staged = self._stage_upload(staging / asset_id, filename, extension, payload)
            prepared = {
                "kind": "create",
                "asset_id": asset_id,
                "filename_original": filename,
                "checksum_sha256": checksum,
                **staged,
                "auto_add_to_queue": auto_add_to_queue,
                "id": None,
            }
            prepared["id"] = prepared["asset_id"]
            prepared_uploads.append(prepared)
            if duplicate_policy != "keep_both":
                batch_checksum_map[checksum] = {"id": prepared["asset_id"]}

        return prepared_uploads, duplicates

    def _stage_upload(self, directory, filename, extension, payload):
        directory.mkdir(mode=0o700)
        # No route serves this private original. Preserve EXIF and ICC for
        # decoding without another lossy JPEG generation on the display.
        (directory / "source").write_bytes(payload)
        with self.media_store.full_size_image, self._load_image(filename, payload) as image:
            size = image.size
            if extension in {"heic", "heif"}:
                extension = "png"
            fmt = "JPEG" if extension in {"jpeg", "jpg"} else extension.upper()
            stored_name = f"original.{extension}"
            path = directory / stored_name
            if fmt == "JPEG":
                jpeg = image if image.mode == "RGB" else image.convert("RGB")
                jpeg.save(path, format=fmt, quality=92)
            else:
                image.save(path, format=fmt)
            thumbnails = []
            for label, limit in (("md", 768), ("sm", 256)):
                image.thumbnail((limit, limit))
                with io.BytesIO() as encoded:
                    image.save(encoded, format="WEBP")
                    thumbnails.append((f"thumbnail_{label}", f"{label}.webp", image.size, encoded.getvalue()))
            return {
                "size": size, "stored_name": stored_name, "stored_extension": extension,
                "stored_mime_type": mimetypes.guess_type(stored_name)[0] or "application/octet-stream",
                "file_size_bytes": path.stat().st_size, "thumbnails": thumbnails,
            }

    def update_asset(self, asset_id: str, updates: dict):
        if not isinstance(updates, dict) or set(updates) - {"caption", "favorite"}:
            raise ValueError("Expected caption or favorite")
        safe_updates = {}
        if "caption" in updates:
            if updates["caption"] is not None and not isinstance(updates["caption"], str):
                raise ValueError("Caption must be text or null")
            safe_updates["caption"] = updates["caption"]
        if "favorite" in updates:
            if not isinstance(updates["favorite"], bool):
                raise ValueError("Favorite must be a boolean")
            safe_updates["favorite"] = int(bool(updates["favorite"]))
        safe_updates["updated_at"] = utcnow_iso()
        asset = self.assets_repo.update_asset(asset_id, safe_updates)
        if not asset:
            return None
        return self.serialize_asset(asset_id)

    def delete_assets(self, asset_ids: list[str]):
        if not asset_ids or not all(isinstance(key, str) and key.replace("-", "").replace("_", "").isalnum()
                                    for key in asset_ids):
            raise ValueError("Invalid asset ids")
        keys = list(dict.fromkeys(asset_ids))
        with self.assets_repo.database.connection(write=True):
            if not all(self.assets_repo.get_asset(key) for key in keys):
                raise ValueError("One or more selected assets no longer exist")
            # Foreign keys remove queue, crop and thumbnail rows atomically.
            for asset_id in keys:
                self.assets_repo.delete_asset(asset_id)
            self.queue_repo.normalize_positions()
        for asset_id in keys:
            self.media_store.delete_asset_files(asset_id)

    def get_original_path(self, asset_id: str) -> Path | None:
        asset = self.assets_repo.get_asset(asset_id)
        if not asset:
            return None
        return self.media_store.original_path(asset_id, asset["filename_stored"])

    def get_thumbnail_path(self, asset_id: str, size: str) -> Path | None:
        kind = {"sm": "thumbnail_sm", "md": "thumbnail_md"}.get(size)
        if not kind:
            return None
        variant = self.assets_repo.get_variant(asset_id, kind)
        if not variant:
            return None
        return Path(variant["path"])

    def get_crop_profile(self, asset_id: str):
        if not self.assets_repo.get_asset(asset_id):
            return None
        return self._serialize_crop_profile(self.assets_repo.get_crop_profile(asset_id))

    def update_crop_profile(self, asset_id: str, crop_profile: dict):
        asset = self.assets_repo.get_asset(asset_id)
        if not asset:
            return None

        normalized = self._normalize_crop_profile(asset, crop_profile)
        saved = self.assets_repo.upsert_crop_profile(
            {
                "asset_id": asset_id,
                "crop_x": normalized["x"],
                "crop_y": normalized["y"],
                "crop_width": normalized["width"],
                "crop_height": normalized["height"],
                "updated_at": utcnow_iso(),
            }
        )
        self.assets_repo.update_asset(asset_id, {"updated_at": utcnow_iso()})
        return self._serialize_crop_profile(saved)

    def delete_crop_profile(self, asset_id: str):
        asset = self.assets_repo.get_asset(asset_id)
        if not asset:
            return None
        deleted = self.assets_repo.delete_crop_profile(asset_id)
        if deleted:
            self.assets_repo.update_asset(asset_id, {"updated_at": utcnow_iso()})
        return deleted

    def _read_limited_upload(self, file) -> bytes:
        max_bytes = self.MAX_UPLOAD_BYTES
        chunks = []
        total = 0

        while True:
            chunk = file.stream.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise ValueError(f"Uploaded file '{file.filename or 'upload'}' exceeds the {max_bytes // (1024 * 1024)} MB limit")
            chunks.append(chunk)

        return b"".join(chunks)

    def _load_image(self, filename: str, payload: bytes) -> Image.Image:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(io.BytesIO(payload)) as image:
                    width, height = image.size
                    if width * height > self.MAX_IMAGE_PIXELS:
                        raise ValueError(
                            f"Uploaded image '{filename}' exceeds the {self.MAX_IMAGE_PIXELS // 1_000_000} megapixel limit"
                        )
                    return normalize_photo(image)
        except ValueError:
            raise
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
            raise ValueError(f"Uploaded file '{filename}' is not a supported image") from exc

    def _serialize_crop_profile(self, crop_profile: dict | None):
        if not crop_profile:
            return None
        return {
            "x": float(crop_profile["crop_x"]),
            "y": float(crop_profile["crop_y"]),
            "width": float(crop_profile["crop_width"]),
            "height": float(crop_profile["crop_height"]),
            "updated_at": crop_profile["updated_at"],
        }

    def _normalize_crop_profile(self, asset: dict, crop_profile: dict):
        if not isinstance(crop_profile, dict):
            raise ValueError("Crop profile must be an object")
        required = {"x", "y", "width", "height"}
        missing = required - set(crop_profile.keys())
        if missing:
            missing_fields = ", ".join(sorted(missing))
            raise ValueError(f"Crop profile is missing fields: {missing_fields}")

        try:
            x = float(crop_profile["x"])
            y = float(crop_profile["y"])
            width = float(crop_profile["width"])
            height = float(crop_profile["height"])
        except (TypeError, ValueError) as exc:
            raise ValueError("Crop profile values must be numeric") from exc

        if not all(math.isfinite(n) for n in (x, y, width, height)):
            raise ValueError("Crop coordinates must be finite")
        if width <= 0 or height <= 0:
            raise ValueError("Crop width and height must be positive")
        if x < 0 or y < 0:
            raise ValueError("Crop origin must be within the image bounds")
        if x + width > 1.0 + 1e-6 or y + height > 1.0 + 1e-6:
            raise ValueError("Crop profile must stay within the image bounds")

        # At 1× cover, one normalized edge is 1.0. A panorama can already
        # cover less than 5% on its short crop axis before any zoom.
        if max(width, height) < 0.05:
            raise ValueError("Crop area is too small")

        target_width, target_height = self.device_settings_service.get_resolution()
        orientation = self.device_settings_service.get_setting("orientation", "horizontal")
        if orientation == "vertical":
            target_width, target_height = target_height, target_width
        target_aspect = target_width / target_height
        image_width = float(asset["width"])
        image_height = float(asset["height"])
        crop_aspect = (width * image_width) / (height * image_height)
        if not math.isclose(crop_aspect, target_aspect, rel_tol=0.02, abs_tol=0.02):
            raise ValueError("Crop profile must match the device aspect ratio")

        return {
            "x": x,
            "y": y,
            "width": width,
            "height": height,
        }

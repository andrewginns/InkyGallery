import io
import json

import pytest
from PIL import Image, ImageCms

from services.device_settings_service import DeviceSettingsService
from utils.atomic import atomic_write
from utils.photo import load_for_display


def test_jpeg_draft_respects_crop_and_orientation(tmp_path):
    path = tmp_path / "rotated.jpg"
    exif = Image.Exif()
    exif[274] = 6
    image = Image.new("RGB", (3200, 2000), "navy")
    image.save(path, exif=exif, quality=91)
    image.close()
    with load_for_display(path, (480, 800)) as fitted:
        assert fitted.size == (1000, 1600)
        assert not fitted.info
    with load_for_display(path, (480, 800), {"crop_width": 0.30, "crop_height": 0.3125}) as tight:
        assert tight.size == (2000, 3200)
        assert tight.crop((0, 0, 600, 1000)).size == (600, 1000)


def test_transparent_pixel_uses_the_matte(tmp_path):
    path = tmp_path / "alpha.png"
    Image.new("RGBA", (20, 20), (255, 0, 0, 0)).save(path)
    assert load_for_display(path, (20, 20)).getpixel((0, 0)) == (255, 255, 255)
    assert load_for_display(path, (20, 20), matte="#001234").getpixel((0, 0)) == (0, 18, 52)


def test_private_source_keeps_metadata_and_public_image_is_upright(app, client):
    data = io.BytesIO()
    exif = Image.Exif()
    exif[274] = 6
    exif[270] = "private EXIF marker"
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    Image.new("RGB", (180, 90), "orange").save(data, "JPEG", exif=exif, icc_profile=profile)
    original = data.getvalue()
    resp = client.post("/api/assets", data={"files[]": (io.BytesIO(original), "photo.jpg")})
    assert resp.status_code == 201, resp.json
    asset = resp.json["created"][0]
    assert (asset["width"], asset["height"]) == (90, 180)
    source = app.extensions["media_store"].original_dir(asset["id"]) / "source"
    assert source.read_bytes() == original
    public = client.get(asset["original_url"])
    assert b"private EXIF marker" not in public.data
    with Image.open(io.BytesIO(public.data)) as converted:
        assert converted.size == (90, 180)
        assert not converted.getexif()
    assert client.get("/api/assets/" + asset["id"] + "/source").status_code == 404
    service = app.extensions["display_service"]
    assert service._fitted(asset["id"], "cover", "blur", None).size == (480, 800)


def test_atomic_failure_preserves_previous_file(tmp_path, monkeypatch):
    path = tmp_path / "original"
    path.write_bytes(b"saved")

    def fail(*args):
        raise OSError("write failed")

    monkeypatch.setattr("utils.atomic.os.replace", fail)
    with pytest.raises(OSError):
        atomic_write(path, b"new")
    assert path.read_bytes() == b"saved"
    assert list(tmp_path.iterdir()) == [path]


def test_settings_migrate_without_double_darkening(tmp_path):
    path = tmp_path / "old.json"
    path.write_text(json.dumps({"name": "local", "image_settings": {"brightness": 1, "saturation": 1.2}}))
    svc = DeviceSettingsService(path)
    migrated = svc.get_settings()
    assert migrated["name"] == "local"
    assert migrated["image_settings"]["brightness"] == 1
    assert migrated["image_settings"]["saturation"] == 1.2
    assert migrated["image_settings"]["dither_mode"] == "photo"
    for val in [float("nan"), float("inf"), None, True, []]:
        with pytest.raises(ValueError):
            svc.update_settings({"image_settings": {"brightness": val}})
        assert svc.get_settings() == migrated


def test_upload_batch_validation_leaves_no_staged_files(client, app, sample_png_bytes):
    resp = client.post("/api/assets", data={"files[]": [
        (io.BytesIO(sample_png_bytes), "first.png"), (io.BytesIO(b"broken"), "last.png"),
    ]})
    assert resp.status_code == 400
    store = app.extensions["media_store"]
    assert list(store.originals_dir.iterdir()) == []
    assert list(store.thumbnails_dir.iterdir()) == []


def test_second_upload_error_rolls_back_batch_and_queue(client, app, monkeypatch):
    service = app.extensions["asset_service"]
    real = service.assets_repo.create_variant
    count = 0

    def fail_third(record):
        nonlocal count
        count += 1
        if count == 3:
            raise OSError("full disk")
        return real(record)

    monkeypatch.setattr(service.assets_repo, "create_variant", fail_third)
    images = []
    for color in ("green", "blue"):
        data = io.BytesIO()
        Image.new("RGB", (12, 20), color).save(data, "PNG")
        data.seek(0)
        images.append((data, f"{color}.png"))
    result = client.post("/api/assets", data={"files[]": images, "auto_add_to_queue": "true"})
    assert result.status_code == 500
    assert count == 3
    assert not client.get("/api/assets").json["items"]
    assert not client.get("/api/queue").json["items"]
    assert not list(service.media_store.originals_dir.iterdir())
    assert not list(service.media_store.thumbnails_dir.iterdir())


def test_slow_frame_cache_preserves_pixels_and_honours_file_revision(tmp_path, app, monkeypatch):
    from itertools import count

    timer = count(0, 2)
    monkeypatch.setattr("services.display_service.monotonic", lambda: next(timer))
    service = app.extensions["display_service"]
    path = tmp_path / "slow.png"
    Image.new("RGB", (48, 80), (35, 76, 230)).save(path)
    dims = (480, 800)

    def load(revision):
        return service._cached_fit(path, revision, dims, (), "cover", "blur", None)

    first = load(1)
    for rev in (2, 3, 4):
        load(rev)
    assert load(1).tobytes() == first.tobytes()
    assert service.cache_info()["slow_hits"] == 1
    Image.new("RGB", (48, 80), "green").save(path)
    assert load(5).tobytes() != first.tobytes()
    for rev in range(6, 18):
        load(rev)
    stats = service.cache_info()
    assert 0 < stats["slow_bytes"] <= 16 * 1024 * 1024
    assert service._slow_bytes == sum(map(len, service._slow_frames.values()))


def test_original_decode_budget_is_shared_by_upload_and_preview(client, app, monkeypatch, sample_png_bytes):
    from concurrent.futures import ThreadPoolExecutor
    import threading

    asset_id = client.post("/api/assets", data={"files[]": (io.BytesIO(sample_png_bytes), "first.png")}).json["created"][0]["id"]
    upload = app.extensions["asset_service"]
    display = app.extensions["display_service"]
    active = threading.Event()
    release = threading.Event()
    preview_started = threading.Event()
    decoded = threading.Event()
    opened = upload._load_image
    fit = display._apply_render_mode

    def hold_original(*args):
        with_original = opened(*args)
        active.set()
        assert release.wait(10)
        return with_original

    def note_preview(*args):
        decoded.set()
        return fit(*args)

    def preview():
        preview_started.set()
        return display._fitted(asset_id, "cover", "none", None)

    monkeypatch.setattr(upload, "_load_image", hold_original)
    monkeypatch.setattr(display, "_apply_render_mode", note_preview)
    with ThreadPoolExecutor(max_workers=2) as pool:
        try:
            new_file = pool.submit(client.post, "/api/assets", data={
                "files[]": (io.BytesIO(sample_png_bytes), "again.png"), "duplicate_policy": "keep_both",
            })
            assert active.wait(5)
            fitted = pool.submit(preview)
            assert preview_started.wait(5)
            assert not decoded.wait(0.25)
        finally:
            release.set()
        assert new_file.result().status_code == 201
        assert fitted.result().size == (480, 800)
        assert decoded.is_set()

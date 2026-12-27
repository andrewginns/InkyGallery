import io
import warnings

import pytest
from PIL import Image

from display.spectra import PURE, SpectraRenderer, available_modes


def activate(client, color=(190, 220, 240)):
    image = Image.new("RGB", (48, 80), color)
    payload = io.BytesIO()
    image.save(payload, "PNG")
    payload.seek(0)
    upload = client.post("/api/assets", data={"files[]": (payload, "test.png")})
    asset_id = upload.json["created"][0]["id"]
    response = client.post("/api/queue/apply-now", json={"asset_id": asset_id})
    assert response.status_code == 201, response.json
    return asset_id


class FakePanel:
    def __init__(self):
        self.speed = 8
        self.border_colour = 0
        self.calls = []
        self.timeout = False

    def set_image(self, frame, saturation):
        assert frame.mode == "P"
        assert len(frame.palette.colors) == 6
        self.frame = frame.copy()

    def show(self):
        self.calls.append(self.frame.tobytes())
        if self.timeout:
            warnings.warn("Busy Wait: Timed out after 40.00s")


def fake_driver(app, monkeypatch):
    writer = app.extensions["display_service"].display_manager.display
    panel = FakePanel()

    def initialize():
        writer.hardware_enabled = True
        writer.hardware_ready = True
        writer.inky_display = panel
        writer.detected_resolution = [800, 480]
        writer.driver_module = "inky.inky_e673"
        writer.variant = 22
        writer._last_write = None

    monkeypatch.setattr(writer, "initialize_display", initialize)
    initialize()
    return writer, panel


def test_full_refresh_deduplicates_final_pixels_but_respects_force(client, app, monkeypatch):
    writer, panel = fake_driver(app, monkeypatch)
    activate(client)
    state = client.get("/api/playback").json["state"]
    assert client.post("/api/playback/rerender-active").status_code == 200
    assert len(panel.calls) == 1
    assert writer.skips == 1
    assert client.post("/api/playback/rerender-active", json={"force": "true"}).status_code == 400
    result = client.post("/api/playback/rerender-active", json={"force": True})
    assert result.status_code == 200
    assert len(panel.calls) == 2
    assert result.json["display_expires_at"] == state["display_expires_at"]
    assert result.json["active_queue_item_id"] == state["active_queue_item_id"]
    assert client.post("/api/playback/next").status_code == 200
    assert writer.skips == 2
    assert len(panel.calls) == 2
    assert client.get("/api/display/status").json["fit_cache"]["hits"] >= 3
    # Border and mode changes must never be concealed by identical pixel bytes.
    panel.border_colour = 1
    assert client.post("/api/playback/rerender-active").status_code == 200
    panel.speed = 9
    assert client.post("/api/playback/rerender-active").status_code == 200
    assert len(panel.calls) == 4


def test_busy_timeout_cancels_commit_and_retries_the_same_frame(client, app, monkeypatch):
    writer, panel = fake_driver(app, monkeypatch)
    activate(client)
    old = client.get("/api/playback").json["state"]
    panel.timeout = True
    failed = client.post("/api/playback/rerender-active", json={"force": True})
    assert failed.status_code == 503
    assert "Busy Wait" in failed.json["error"]
    assert not writer.hardware_ready
    assert client.get("/api/playback").json["state"]["last_rendered_at"] == old["last_rendered_at"]
    panel.timeout = False
    assert client.post("/api/playback/rerender-active").status_code == 200
    assert len(panel.calls) == 3
    assert writer.hardware_ready
    assert writer.init_error is None


def test_panel_preview_is_read_only_and_matches_final_row_order(client, app, monkeypatch):
    writer, panel = fake_driver(app, monkeypatch)
    assert client.post("/api/display/preview", json={}).status_code == 400
    activate(client)
    current = client.get("/api/device/settings").json
    before = client.get("/api/playback").json["state"]
    resp = client.post("/api/display/preview", json={})
    assert resp.status_code == 200
    assert resp.cache_control.no_store
    assert resp.mimetype == "image/png"
    preview = Image.open(io.BytesIO(resp.data))
    assert preview.size == (480, 800)
    assert preview.transpose(Image.Transpose.ROTATE_90).tobytes() == panel.calls[-1]
    different = client.post("/api/display/preview", json={"image_settings": {"dither_mode": "classic"}})
    assert different.data != resp.data
    assert len(panel.calls) == 1 and writer.skips == 0
    assert current == client.get("/api/device/settings").json
    assert client.get("/api/playback").json["state"]["last_rendered_at"] == before["last_rendered_at"]
    assert client.post("/api/display/preview", json={"resolution": [1, 1]}).status_code == 400
    assert client.patch("/api/device/settings", json={"image_settings": {"dither_mode": "unknown"}}).status_code == 400


def test_photo_keeps_white_and_recovers_sky():
    renderer = SpectraRenderer()
    sky = Image.new("RGB", (240, 160), (190, 220, 240))
    white = Image.new("RGB", sky.size, "white")
    assert renderer.quantize(sky, "classic", 0.5).getextrema() == (1, 1)
    assert renderer.quantize(white, "photo", 0.5).getextrema() == (1, 1)
    assert renderer.quantize(sky, "photo", 0.5).histogram()[4] > 0.15 * sky.width * sky.height
    grey = Image.linear_gradient("L").convert("RGB")
    assert renderer.quantize(grey, "graphics", 0.5).getextrema() == (0, 1)


@pytest.mark.parametrize("mode", available_modes())
def test_six_ink_codes_survive_every_mode(mode):
    renderer = SpectraRenderer()
    image = Image.new("RGB", (6, 1))
    image.putdata(PURE)
    result = renderer.quantize(image, mode, 0.5)
    assert result.tobytes() == bytes(range(6))
    assert result.convert("RGB").tobytes() == image.tobytes()


def test_driver_codes_round_trip_without_gpio():
    driver = pytest.importorskip("inky.inky_e673")
    # Only set_image() is exercised here. Bypass all EEPROM and GPIO initialisation.
    device = driver.Inky.__new__(driver.Inky)
    device.width = device.cols = 800
    device.height = device.rows = 480
    frame = SpectraRenderer().quantize(
        Image.linear_gradient("L").resize((800, 480)).convert("RGB"), "photo", 0.5
    )
    expected = frame.tobytes().translate(bytes([0, 1, 2, 3, 5, 6] + [255] * 250))
    device.set_image(frame)
    assert device.buf.astype("uint8").tobytes() == expected


def test_profile_import_orders_by_name(tmp_path, monkeypatch):
    ep = pytest.importorskip("epaper_dithering")
    base = SpectraRenderer()
    reverse = ep.Palette(list(reversed(base.palette.entries)))
    path = tmp_path / "palette.json"
    path.write_text(reverse.to_json())
    monkeypatch.setenv("INKYGALLERY_PALETTE_PATH", str(path))
    custom = SpectraRenderer()
    assert custom.profile == "custom"
    assert custom.preview_colors == base.preview_colors
    path.write_text("{}")
    assert SpectraRenderer().profile == "driver"

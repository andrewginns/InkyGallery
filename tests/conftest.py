import io
import sys
from pathlib import Path

import pytest
from PIL import Image


PROJECT_ROOT = Path(__file__).resolve().parents[1]
SRC_DIR = PROJECT_ROOT / "src"

if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))


@pytest.fixture(autouse=True)
def isolated_runtime_state(monkeypatch, tmp_path):
    monkeypatch.setenv("INKY_SKIP_HARDWARE", "1")
    monkeypatch.setenv("INKYGALLERY_DEVICE_CONFIG_PATH", str(tmp_path / "device.json"))
    monkeypatch.setenv("INKYGALLERY_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("INKYGALLERY_CURRENT_IMAGE_PATH", str(tmp_path / "current.png"))


@pytest.fixture
def app():
    from app import create_app

    app = create_app()
    yield app
    app.extensions["playback_controller"].stop()


@pytest.fixture
def client(app):
    return app.test_client()


@pytest.fixture
def sample_png_bytes():
    image = Image.new("RGB", (64, 48), color=(12, 34, 56))
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    buffer.seek(0)
    return buffer.getvalue()

"""Run browser checks or regenerate docs on a loopback-only, empty Gallery."""

import argparse
import logging
import os
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

from werkzeug.serving import make_server


UI = Path(__file__).resolve().parents[1]
SRC = UI.parent / "src"
COMMANDS = {
    "verify": "verify-ui-flows.mjs",
    "readme": "capture-readme-screenshots.mjs",
    "mobile": "capture-mobile-screenshots.mjs",
}


def run(command):
    with tempfile.TemporaryDirectory(prefix="gallery-browser-") as directory:
        storage = Path(directory)
        os.environ.update(
            INKY_SKIP_HARDWARE="1", INKYGALLERY_BUTTONS="0",
            INKYGALLERY_FRONTEND_DIR=str(SRC / "static" / "app"),
            INKYGALLERY_DATA_DIR=str(storage / "data"),
            INKYGALLERY_DEVICE_CONFIG_PATH=str(storage / "device.json"),
            INKYGALLERY_CURRENT_IMAGE_PATH=str(storage / "current.png"),
        )
        os.environ.pop("INKYGALLERY_PALETTE_PATH", None)
        sys.path.insert(0, str(SRC))
        from app import create_app

        app = create_app()
        logging.getLogger("werkzeug").setLevel(logging.WARNING)
        try:
            with make_server("127.0.0.1", 0, app, threaded=True) as server:
                url = f"http://127.0.0.1:{server.server_port}"
                worker = threading.Thread(target=server.serve_forever, daemon=True)
                worker.start()
                try:
                    subprocess.run(
                        ["node", "scripts/" + COMMANDS[command]], cwd=UI, check=True,
                        env={**os.environ, "SCREENSHOT_URL": url},
                    )
                finally:
                    server.shutdown()
                    worker.join()
        finally:
            app.extensions["playback_controller"].stop()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", nargs="?", default="verify", choices=COMMANDS)
    run(parser.parse_args().command)

# InkyGallery

InkyGallery is a photo library and slideshow controller for the [Pimoroni Inky Impression](https://shop.pimoroni.com/products/inky-impression?variant=55186435244411). Use your phone to upload photos, choose crops, arrange the queue and control the frame over your local network.

![Now Playing, Library, Queue and Settings in the mobile web app](docs/readme/showcase.png)

## Try it without a display

The repository includes a built web app. With Python 3.11 or newer and [uv](https://docs.astral.sh/uv/), run the simulator from the project root.

```bash
INKY_SKIP_HARDWARE=1 uv run --locked --extra photos python run.py
```

Open [Gallery on this computer](http://localhost:8080/). Start in **Library → Upload**, then choose **Start slideshow**. Selecting a thumbnail previews it. **Apply** sends it to the frame. **Back to live** leaves the timer alone.

## Run on a Raspberry Pi

Enable the interfaces required by your Inky display, then install the driver and photo presets. Use one Gallery process for the panel. Stop any other display controller before starting it.

```bash
uv sync --locked --extra hardware --extra photos
.venv/bin/python -m waitress --listen=0.0.0.0:8080 run:app
```

For an existing service, back up the data, device settings and local certificates first. Stop Gallery between refreshes, update the checkout and environment, then start the service again. The [systemd example](deploy/systemd/inkygallery.service) runs the built UI without Node on the Pi.

Gallery has no user accounts. Use a trusted local network. For home-screen installation and offline reconnection from a phone, serve the app over trusted HTTPS. Only the application shell goes in the service worker cache.

## Compare inks on Spectra 6

Choose **Preview inks** in Now Playing or Settings. Pick a second method under **Compare with**, move the divider and tap a region for 3× detail. Neither preview writes to the display. **Save Changes** affects future renders. **Redraw current photo** forces a physical refresh without advancing the slideshow.

See the [Spectra 6 guide](docs/spectra6.md) for presets, panel buttons, colour estimates and troubleshooting. The [mobile screenshots](inky-gallery-ui/docs/screenshots/mobile-430x932/) use sample artwork.

## Development and verification

```bash
uv sync --locked --extra hardware --extra photos
.venv/bin/python -m pytest -q
cd inky-gallery-ui
pnpm install --frozen-lockfile
pnpm lint
pnpm build
pnpm exec playwright install chromium
cd ..
.venv/bin/python inky-gallery-ui/scripts/run-local-ui.py verify
```

Run the tests on a development machine. The Python suite disables hardware. The browser runner starts an empty, temporary Gallery on loopback and removes its data on exit. Substitute `readme` or `mobile` for `verify` to regenerate the sample screenshots. The README showcase also uses FFmpeg and DejaVu Sans.

The [backend guide](docs/backend-image-library-spec.md) and [UI guide](docs/ui-designer-spec.md) describe the implementation. A running instance serves API documentation at `/api/docs`.

## Attribution

InkyGallery is inspired by [InkyPi](https://github.com/fatihak/InkyPi). Parts of the backend image-loading and Inky hardware communication path were copied or adapted from that codebase.

Built by Codex ❤️

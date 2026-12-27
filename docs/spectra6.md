# Inky Impression 7.3″ Spectra 6

Gallery selects its six-ink renderer for the E673 on EEPROM variants 22 and 26. Other displays retain the driver's RGB path. For a fresh install, use `uv sync --locked --extra hardware --extra photos` and run the service with `.venv/bin/python`. The photos extra supplies OpenDisplay 7.1.0. The display uses Inky 2.8.0 at its default NORMAL speed.

## Settings

Open **Settings → Image Enhancement → Dithering**. **Preview inks** uses the selected queue photo or, if nothing is selected, the live photo. In Settings it includes unsaved slider changes. In Now Playing it uses the saved settings.

Use **Compare with** to try a second dither method with the same settings and crop. The primary method is on the left. Move the divider to compare details, then tap the image to magnify that spot. Keyboard users can press Enter to zoom and use the arrow keys to move. Tap **Fit** to return. The comparison does not select a new preset or drive the panel.

<img src="../inky-gallery-ui/docs/screenshots/mobile-430x932/11-ink-comparison.png" alt="The comparison divider separates two simulated ink patterns on the same artwork" width="300">

| Mode | Best starting point |
| --- | --- |
| Photo · Paper white | Everyday photos. Start at brightness 1.00, saturation 1.20 and Inky Saturation 0.50. The renderer scales highlights to the blended white ink before Floyd–Steinberg diffusion. |
| Fine photo · Burkes + DBS | Try for favourite photos. Direct Binary Search refines the dots for viewing at a distance. Preparation can take several seconds on a Pi 3. |
| Atkinson | An alternative error diffusion pattern for stronger edges. Compare highlight detail before switching. |
| Graphics · Neutral text | Pure inks, with an 8 × 8 ordered black and white pattern for neutral tones. |
| Classic · Floyd–Steinberg | Original Gallery colour mapping. Try brightness 0.85 here as an alternative to Photo. |

The last two sliders are different. Saturation adjusts source colours. Inky Saturation blends the matching palette for Photo and Classic. Brightness and other adjustments are global. **Save Changes** affects future renders. **Redraw current photo** explicitly forces the active photo onto the panel without advancing the queue or resetting its timer.

For an already dithered test card, use a 480 × 800 PNG containing the six pure RGB ink codes. Choose Cover, reset the crop and use 1.00 for brightness, contrast, sharpness and saturation. This preserves the intended ink pattern.

## Buttons and playback

On the supported Raspberry Pi display, A goes back, B advances, C pauses and D resumes. Gallery uses [Pimoroni's button inputs](https://github.com/pimoroni/inky/blob/main/examples/7color/buttons.py) with a 150 ms debounce per button. It leaves lines owned by other programs alone. To use another button handler, set `INKYGALLERY_BUTTONS=0` for the service.

While the panel is busy, consecutive Previous and Next requests share a single refresh at the intended destination. Pause and Resume separate groups of presses. Explicit Apply and Redraw requests stay independent. The controller only changes the active item when the render succeeds. The status API reports the button listener, pending count and recent navigation outcomes.

In the last minute before a predictable automatic transition, Gallery prepares the next photo in RAM. It checks the crop, settings and queue again at the deadline. Shuffle and short intervals skip this step. The most recent uncached decode, fit, enhancement and quantisation times are separate from the duration of the physical refresh.

## Implementation and operation

* The display receives a six-entry indexed image with pure RGB codes. The preview uses the same indices with estimated ink colours. Room lighting, temperature and panel variation affect the physical result.
* The driver estimates are the default. To use an independently measured panel profile, set the service environment variable `INKYGALLERY_PALETTE_PATH` to a six-entry OpenDisplay JSON file, then restart the service. Entries must name all six inks with their standard nominal RGB values. This profile affects Fine photo, Atkinson and the simulated preview. Photo and Classic retain their driver-based slider mapping.
* Gallery caches three fitted images and four final frames in RAM. It also retains up to 16 MiB of packed, screen-sized RGB data for fits taking at least 1.25 seconds. Uploads and uncached fits share one full-resolution processing slot. Cached images remain available during uploads.
* The write guard compares the final pattern and display settings to the last successful write. Startup, driver errors and BUSY timeouts clear the guard. New uploads retain private source bytes alongside a normalised browser copy. Deleting an asset removes both. Existing photos require no migration.
* `GET /api/display/status` reports the running revision, driver, model, active mode timings, cache counters and physical write counts. `POST /api/display/preview` accepts optional image_settings and inverted_image fields in a JSON object. `POST /api/playback/rerender-active` accepts an optional JSON object with a boolean force field.
* `GET /api/snapshot` returns playback, device settings, display status and a catalogue revision. The web app polls every five seconds while visible and idle. Library and queue data are fetched on revision changes. A fitted JPEG supplies the Now Playing view. The six-ink simulation is a separate PNG.
* Apply, Redraw, Cancel and ink simulation accept an optional `expected` object with `asset_id` and `queue_item_id`. Use null for the queue ID if the asset is unqueued. A changed target returns HTTP 409. Reload playback before trying again.
* Run `uv run --locked --extra photos --extra hardware pytest -q` in a development copy. Tests disable hardware and use temporary data directories. UI checks that seed assets must use a disposable local instance. Build the React bundle off-device to minimise downtime.

## Checking the frame

1. Open Settings and check the driver, Gallery revision, button mapping and last physical refresh duration. `/api/display/status` also reports `hardware_ready`, `init_error`, `refreshing`, `last_render`, `preload` and the two cache summaries.
2. If a preview works but the display stays unchanged, check for a pending Apply, an identical frame, or a hardware error. A repeated pattern is skipped after a successful write. Use Redraw only when you want to force another physical refresh.
3. If the buttons are unavailable, check the GPIO owner and service permissions before changing wiring. A button conflict leaves web playback available.
4. To return to the older rendering style, choose Classic. If rolling back the software, restore the earlier source and matching virtual environment and remove the `dither_mode` image setting if the earlier version rejects it. Keep the current library and playback data.

## References

The [Pimoroni driver](https://github.com/pimoroni/inky/blob/v2.8.0/inky/inky_e673.py) defines the panel codes and ink estimates. [eink-photo-frame](https://github.com/HaoLyu666/eink-photo-frame/tree/e692a496a3392d245bfceb09a7f865c35668159e) informed paper-white scaling and duplicate suppression. [OpenDisplay](https://github.com/OpenDisplay/epaper-dithering/tree/13e834bdd1b2ddabe21856d67dd23d093a54e4a4) provides the optional native dithering library. InkyPi's [image loading](https://github.com/fatihak/InkyPi/pull/809) and [colour mode](https://github.com/fatihak/InkyPi/pull/815) proposals informed the crop-aware loading and graphics choices.

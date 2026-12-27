# Inky Impression 7.3″ Spectra 6

Gallery selects its six-ink renderer for the E673 on EEPROM variants 22 and 26. Other displays retain the driver's RGB path. For a fresh install, use `uv sync --frozen --extra hardware --extra photos`. The photos extra supplies OpenDisplay 7.1.0. The display uses Inky 2.8.0 at its default NORMAL speed.

## Settings

Open **Settings → Image Enhancement → Dithering**. Preview inks works on the selected queue photo, or the active photo when there is no selection. It uses unsaved slider changes without writing the screen. In Now Playing, tap the large image to open its detail view and use **Preview inks** there.

| Mode | Best starting point |
| --- | --- |
| Photo · Paper white | Everyday photos. Start at brightness 1.00, saturation 1.20 and Inky Saturation 0.50. The renderer scales highlights to the blended white ink before Floyd–Steinberg diffusion. |
| Fine photo · Burkes + DBS | Try for favourite photos. Direct Binary Search refines the dots for viewing at a distance. Preparation can take several seconds on a Pi 3. |
| Atkinson | An alternative error diffusion pattern for stronger edges. Compare highlight detail before switching. |
| Graphics · Neutral text | Pure inks, with an 8 × 8 ordered black and white pattern for neutral tones. |
| Classic · Floyd–Steinberg | Original Gallery colour mapping. Try brightness 0.85 here as an alternative to Photo. |

The last two sliders are different. Saturation adjusts source colours. Inky Saturation blends the matching palette for Photo and Classic. Brightness and other adjustments are global. **Save Changes** affects future renders. **Redraw current photo** explicitly forces the active photo onto the panel without advancing the queue or resetting its timer.

Use a prepared 480 × 800 six-ink test PNG at brightness 1.00, saturation 1.20, Inky Saturation 0.50, contrast 1.00 and sharpness 1.00, with Cover and no crop. Preserve its original dimensions.

## Implementation and operation

* The display receives a six-entry indexed image with pure RGB codes. The preview uses the same indices with estimated ink colours. Room lighting, temperature and panel variation affect the physical result.
* The driver estimates are the default. To use an independently measured panel profile, set the service environment variable `INKYGALLERY_PALETTE_PATH` to a six-entry OpenDisplay JSON file, then restart the service. Entries must name all six inks with their standard nominal RGB values. This profile affects Fine photo, Atkinson and the simulated preview. Photo and Classic retain their driver-based slider mapping.
* Three fitted images and four final frames are cached in RAM. The write guard compares the final pattern and display settings to the last successful write. Startup, driver errors and BUSY timeouts clear the guard. New uploads retain private source bytes alongside a normalised browser copy. Deleting an asset removes both. Existing photos require no migration.
* `GET /api/display/status` reports the running revision, driver, model, active mode timings, cache counters and physical write counts. `POST /api/display/preview` accepts optional image_settings and inverted_image fields in a JSON object. `POST /api/playback/rerender-active` accepts an optional JSON object with a boolean force field.
* Run `uv run --extra photos --extra hardware pytest -q` in a development copy. Tests disable hardware and use temporary data directories. UI checks that seed assets must use a disposable local instance. Build the React bundle off-device to minimise downtime.

## References

The [Pimoroni driver](https://github.com/pimoroni/inky/blob/v2.8.0/inky/inky_e673.py) defines the panel codes and ink estimates. [eink-photo-frame](https://github.com/HaoLyu666/eink-photo-frame/tree/e692a496a3392d245bfceb09a7f865c35668159e) informed paper-white scaling and duplicate suppression. [OpenDisplay](https://github.com/OpenDisplay/epaper-dithering/tree/13e834bdd1b2ddabe21856d67dd23d093a54e4a4) provides the optional native dithering library. InkyPi's [image loading](https://github.com/fatihak/InkyPi/pull/809) and [colour mode](https://github.com/fatihak/InkyPi/pull/815) proposals informed the crop-aware loading and graphics choices.

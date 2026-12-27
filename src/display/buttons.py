"""Pimoroni Impression buttons. Only the controller may change the display."""
import logging
import os
import threading

logger = logging.getLogger(__name__)

# BCM numbers in label order, per Pimoroni's examples/7color/buttons.py.
BUTTONS = {5: ("A", "previous"), 6: ("B", "next"), 16: ("C", "pause"), 24: ("D", "resume")}


class ImpressionButtons:
    def __init__(self, submit, stop):
        self.submit = submit
        self.stop = stop
        self.last_down = {}
        self.thread = None
        self.state = "disabled"

    def status(self):
        return {"state": self.state, "actions": dict(BUTTONS.values())}

    def start(self):
        if os.getenv("INKYGALLERY_BUTTONS", "1") == "0":
            return
        self.state = "starting"
        self.thread = threading.Thread(target=self._listen, name="inky-buttons", daemon=True)
        self.thread.start()

    def on_press(self, pin, timestamp_ns):
        previous = self.last_down.get(pin)
        if previous is not None and timestamp_ns - previous < 150_000_000:
            return
        self.last_down[pin] = timestamp_ns
        try:
            self.submit(BUTTONS[pin][1])
        except RuntimeError as exc:
            logger.warning("Ignored button press: %s", exc)

    def _listen(self):
        try:
            import gpiod
            import gpiodevice
            from gpiod.line import Bias, Direction, Edge

            with gpiodevice.find_chip_by_platform() as chip:
                offsets = {chip.line_offset_from_id(pin): pin for pin in BUTTONS}
                for offset, pin in offsets.items():
                    info = chip.get_line_info(offset)
                    if info.used or info.direction != Direction.INPUT or info.name != f"GPIO{pin}":
                        raise RuntimeError(f"GPIO{pin} unavailable")
                inputs = gpiod.LineSettings(direction=Direction.INPUT, bias=Bias.PULL_UP, edge_detection=Edge.FALLING)
                with chip.request_lines(consumer="inkygallery-buttons", config=dict.fromkeys(offsets, inputs)) as lines:
                    self.state = "ready"
                    logger.info("Impression buttons ready")
                    while not self.stop.is_set():
                        if lines.wait_edge_events(timeout=0.5):
                            for event in lines.read_edge_events():
                                self.on_press(offsets[event.line_offset], event.timestamp_ns)
                    self.state = "stopped"
        except Exception as exc:
            # Web playback must remain available if another GPIO consumer owns a pin.
            self.state = "unavailable"
            logger.warning("Impression buttons unavailable: %s", exc)

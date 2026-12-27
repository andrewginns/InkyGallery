"""Bounded navigation requests shared by the web app and physical buttons."""
import logging
import threading
from collections import deque
from concurrent.futures import Future

logger = logging.getLogger(__name__)
DIRECTIONS = ("previous", "next")


class Navigation:
    """Drain only after taking the playback lock, so presses during a refresh accumulate."""

    def __init__(self, wake):
        self._lock = threading.Lock()
        self._pending = deque()
        self._recent = deque(maxlen=16)
        self._counter = 0
        self._closed = False
        self._wake = wake

    def submit(self, action):
        if action not in (*DIRECTIONS, "pause", "resume"):
            raise ValueError("Unknown playback action")
        with self._lock:
            if self._closed or len(self._pending) >= 32:
                raise RuntimeError("Playback queue unavailable")
            self._counter += 1
            record = {"id": self._counter, "action": action, "status": "queued"}
            future = Future()
            self._pending.append((record, future))
            self._recent.append(record)
            self._wake()
            return future

    def status(self):
        with self._lock:
            return {"pending": len(self._pending), "recent": [r.copy() for r in self._recent]}

    def drain_one(self, execute):
        with self._lock:
            if not self._pending:
                return False
            batch = [self._pending.popleft()]
            if batch[0][0]["action"] in DIRECTIONS:
                while self._pending and self._pending[0][0]["action"] in DIRECTIONS:
                    batch.append(self._pending.popleft())
            for row, _ in batch[:-1]:
                row["status"] = "replaced"
            final = batch[-1][0]
            final["status"] = "running"
            if self._pending:
                self._wake()
        # Explicit pause/resume commands separate batches. Every waiting client
        # receives the final committed state, or the same display error.
        try:
            state = execute([r["action"] for r, _ in batch])
        except Exception as exc:
            with self._lock:
                final["status"] = "failed"
            logger.warning("Playback action %s failed: %s", final["action"], exc)
            for _, future in batch:
                future.set_exception(exc)
        else:
            with self._lock:
                final["status"] = "complete"
            for _, future in batch:
                future.set_result(state)
        return True

    def close(self):
        with self._lock:
            self._closed = True
            pending, self._pending = self._pending, deque()
            for row, _ in pending:
                row["status"] = "failed"
        for _, future in pending:
            future.set_exception(RuntimeError("Playback stopped"))

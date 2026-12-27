import logging
import random
import threading
from bisect import bisect_left, bisect_right
from datetime import datetime, timezone
from time import monotonic

from display.buttons import ImpressionButtons
from services.navigation import Navigation
from utils.timestamps import utcnow_iso


logger = logging.getLogger(__name__)


class SelectionChanged(Exception):
    """The shared playback target moved since the client last displayed it."""


def _check_selection(state, prefix, expected):
    if expected is None:
        return
    actual = state.get(f"{prefix}_asset_id"), state.get(f"{prefix}_queue_item_id")
    if actual != expected:
        raise SelectionChanged("The photo selection changed. Check Now Playing and try again.")


class PlaybackController:
    VALID_QUEUE_SORT_MODES = {"manual", "name_asc", "name_desc", "uploaded_newest", "uploaded_oldest"}

    def __init__(self, playback_repo, queue_repo, display_service, queue_service=None):
        self.playback_repo = playback_repo
        self.queue_repo = queue_repo
        self.display_service = display_service
        self.queue_service = queue_service
        self.lock = threading.RLock()
        self.wake_event = threading.Event()
        self.stop_event = threading.Event()
        self.thread = None
        self.navigation = Navigation(self.wake_event.set)
        self.buttons = ImpressionButtons(self.navigation.submit, self.stop_event)
        self.preload = {"state": "idle"}
        self._preload_expiry = self._preloader = None

    def start(self):
        if self.thread and self.thread.is_alive():
            return
        self.thread = threading.Thread(target=self._run_loop, daemon=True)
        self.thread.start()
        display = self.display_service.display_manager.display
        if display.spectra6 and (display.versions["pi_model"] or "").startswith("Raspberry Pi"):
            self.buttons.start()

    def stop(self):
        self.stop_event.set()
        self.navigation.close()
        self.wake_event.set()
        for thread in (self.thread, self.buttons.thread, self._preloader):
            if thread:
                thread.join(timeout=2)

    def get_payload(self):
        state = self.playback_repo.get_state()
        state = {
            **state,
            "current_image_url": "/api/current-image",
            "last_rendered_url": "/api/current-image" if state.get("last_rendered_at") else None,
            "time_remaining_seconds": self._time_remaining_seconds(state.get("display_expires_at")),
        }
        return {
            "settings": self.playback_repo.get_settings(),
            "state": state,
            "active_item": self.queue_repo.get_item(state["active_queue_item_id"]) if state.get("active_queue_item_id") else None,
            "preview_item": self.queue_repo.get_item(state["preview_queue_item_id"]) if state.get("preview_queue_item_id") else None,
        }

    def update_settings(self, updates: dict):
        normalized = self.prepare_settings_update(updates)
        return self.commit_prepared_settings(normalized)

    def commit_prepared_settings(self, normalized: dict):
        settings = self.playback_repo.update_settings(normalized)
        self.wake_event.set()
        return settings

    def prepare_settings_update(self, updates: dict):
        normalized = {}
        for key in ("default_timeout_seconds", "loop_enabled", "shuffle_enabled", "auto_advance_enabled", "queue_sort_mode"):
            if key in updates:
                normalized[key] = updates[key]
        if "default_timeout_seconds" in normalized:
            timeout = normalized["default_timeout_seconds"]
            if type(timeout) is not int or not 1 <= timeout <= 2**31 - 1:
                raise ValueError("default_timeout_seconds must be a positive integer")
        for key in ("loop_enabled", "shuffle_enabled", "auto_advance_enabled"):
            if key in normalized:
                if type(normalized[key]) is not bool:
                    raise ValueError(f"{key} must be a boolean")
                normalized[key] = int(normalized[key])
        if "queue_sort_mode" in normalized and (
            not isinstance(normalized["queue_sort_mode"], str) or normalized["queue_sort_mode"] not in self.VALID_QUEUE_SORT_MODES
        ):
            raise ValueError(
                "queue_sort_mode must be one of: manual, name_asc, name_desc, uploaded_newest, uploaded_oldest"
            )
        normalized["updated_at"] = utcnow_iso()
        return normalized

    def preview(self, queue_item_id=None, asset_id=None, direction=None):
        with self.lock:
            target = self._resolve_preview_target(queue_item_id=queue_item_id, asset_id=asset_id, direction=direction)
            current_state = self.playback_repo.get_state()
            if self._matches_active_target(current_state, target):
                return self._clear_preview(current_state)
            state_updates = {
                "preview_queue_item_id": target.get("queue_item_id"),
                "preview_asset_id": target["asset_id"],
                "mode": "preview",
                "updated_at": utcnow_iso(),
            }
            state = self.playback_repo.update_state(state_updates)
            self.wake_event.set()
            return state

    def cancel_preview(self, *, expected=None):
        with self.lock:
            state = self.playback_repo.get_state()
            _check_selection(state, "preview", expected)
            return self._clear_preview(state)

    def _clear_preview(self, state):
        updated = self.playback_repo.update_state({
            "preview_queue_item_id": None,
            "preview_asset_id": None,
            "mode": self._active_mode(state),
            "updated_at": utcnow_iso(),
        })
        self.wake_event.set()
        return updated

    def apply_preview(self, *, expected=None):
        with self.lock:
            state = self.playback_repo.get_state()
            _check_selection(state, "preview", expected)
            preview_asset_id = state.get("preview_asset_id")
            if not preview_asset_id:
                raise ValueError("No preview asset is active")
            preview_queue_item_id = state.get("preview_queue_item_id")
            render_target = self._resolve_render_target(
                asset_id=preview_asset_id,
                queue_item_id=preview_queue_item_id,
            )
            render_result = self.display_service.render_asset(
                render_target["asset_id"],
                fit_mode=render_target.get("fit_mode", "cover"),
                background_mode=render_target.get("background_mode", "blur"),
                background_color=render_target.get("background_color"),
            )
            timeout_seconds = self._resolve_timeout(preview_queue_item_id)
            now = datetime.now(timezone.utc)
            applied = self.playback_repo.update_state(
                {
                    "active_queue_item_id": preview_queue_item_id,
                    "active_asset_id": preview_asset_id,
                    "preview_queue_item_id": None,
                    "preview_asset_id": None,
                    "mode": "displaying",
                    "display_started_at": now.isoformat(),
                    "display_expires_at": self._future_iso(now, timeout_seconds),
                    "last_image_hash": render_result["image_hash"],
                    "last_rendered_at": utcnow_iso(),
                    "updated_at": utcnow_iso(),
                }
            )
            self.wake_event.set()
            return applied

    def simulate(self, overrides, *, expected=None):
        # A preview can run while the physical display is busy.
        settings = self.display_service.device_settings_service.prepare_updated_settings(overrides)
        state = self.playback_repo.get_state()
        prefix = "preview" if state.get("preview_asset_id") else "active"
        _check_selection(state, prefix, expected)
        asset_id = state.get(f"{prefix}_asset_id")
        if not asset_id:
            raise ValueError("Choose an image in Now Playing first")
        target = self._resolve_render_target(asset_id, state.get(f"{prefix}_queue_item_id"))
        return self.display_service.simulate(
            settings, asset_id, fit_mode=target.get("fit_mode", "cover"),
            background_mode=target.get("background_mode", "blur"), background_color=target.get("background_color"),
        )

    def rerender_active(self, *, force=False, expected=None):
        with self.lock:
            state = self.playback_repo.get_state()
            _check_selection(state, "active", expected)
            active_asset_id = state.get("active_asset_id")
            if not active_asset_id:
                raise ValueError("No active asset is live on the device")

            active_queue_item_id = state.get("active_queue_item_id")
            render_target = self._resolve_render_target(
                asset_id=active_asset_id,
                queue_item_id=active_queue_item_id,
            )
            render_result = self.display_service.render_asset(
                render_target["asset_id"],
                force=force,
                fit_mode=render_target.get("fit_mode", "cover"),
                background_mode=render_target.get("background_mode", "blur"),
                background_color=render_target.get("background_color"),
            )
            updated_state = self.playback_repo.update_state(
                {
                    "mode": "preview" if state.get("preview_asset_id") else self._active_mode(state),
                    "last_image_hash": render_result["image_hash"],
                    "last_rendered_at": utcnow_iso(),
                    "updated_at": utcnow_iso(),
                }
            )
            self.wake_event.set()
            return updated_state

    def apply_asset_now(self, asset_id: str, initial_settings: dict | None = None):
        if self.queue_service is None:
            raise RuntimeError("Queue service is required for apply-now operations")

        with self.lock:
            pending = self.queue_service.prepare_insertion(asset_id, initial_settings)
            render_result = self.display_service.render_asset(
                asset_id, fit_mode=pending["fit_mode"], background_mode=pending["background_mode"],
                background_color=pending["background_color"],
            )
            # Keep the long panel refresh outside SQLite. Insertion and playback
            # become visible together, only after the device confirms success.
            with self.playback_repo.database.connection(write=True):
                state = self.playback_repo.get_state()
                queue_item = self.queue_service.insert_prepared(pending, state.get("active_queue_item_id"))
                timeout_seconds = self._resolve_timeout(queue_item["id"])
                now = datetime.now(timezone.utc)
                updated_state = self.playback_repo.update_state(
                    {
                        "active_queue_item_id": queue_item["id"],
                        "active_asset_id": asset_id,
                        "preview_queue_item_id": None,
                        "preview_asset_id": None,
                        "mode": "displaying",
                        "display_started_at": now.isoformat(),
                        "display_expires_at": self._future_iso(now, timeout_seconds),
                        "last_image_hash": render_result["image_hash"],
                        "last_rendered_at": utcnow_iso(),
                        "updated_at": utcnow_iso(),
                    }
                )
            self.wake_event.set()
            return {
                "queue_item": queue_item,
                "state": updated_state,
            }

    def next(self):
        return self.navigation.submit("next").result()

    def previous(self):
        return self.navigation.submit("previous").result()

    def pause(self):
        return self.navigation.submit("pause").result()

    def resume(self):
        return self.navigation.submit("resume").result()

    def _execute_actions(self, actions):
        if actions[0] == "pause":
            return self._pause()
        if actions[0] == "resume":
            return self._resume()
        return self._commit_directions(actions)

    def _pause(self):
        with self.lock:
            current_state = self.playback_repo.get_state()
            state = self.playback_repo.update_state(
                {
                    "preview_queue_item_id": None,
                    "preview_asset_id": None,
                    "mode": "paused" if current_state.get("active_asset_id") else "idle",
                    "display_expires_at": None,
                    "updated_at": utcnow_iso(),
                }
            )
            self.wake_event.set()
            return state

    def _resume(self):
        with self.lock:
            state = self.playback_repo.get_state()
            if not state.get("active_asset_id"):
                raise ValueError("No active asset to resume")
            timeout_seconds = self._resolve_timeout(state.get("active_queue_item_id"))
            now = datetime.now(timezone.utc)
            state = self.playback_repo.update_state(
                {
                    "preview_queue_item_id": None,
                    "preview_asset_id": None,
                    "mode": "displaying",
                    "display_started_at": now.isoformat(),
                    "display_expires_at": self._future_iso(now, timeout_seconds),
                    "updated_at": utcnow_iso(),
                }
            )
            self.wake_event.set()
            return state

    def get_display_status(self, playback=None, device=None):
        settings = playback["settings"] if playback else self.playback_repo.get_settings()
        state = playback["state"] if playback else self.playback_repo.get_state()
        device = device or self.display_service.device_settings_service.get_settings()
        return {
            "resolution": device["resolution"],
            "orientation": device["orientation"],
            "active_asset_id": state.get("active_asset_id"),
            "active_queue_item_id": state.get("active_queue_item_id"),
            "preview_queue_item_id": state.get("preview_queue_item_id"),
            "preview_asset_id": state.get("preview_asset_id"),
            "mode": state.get("mode"),
            "current_image_url": "/api/current-image",
            "current_image_hash": state.get("last_image_hash"),
            "last_rendered_at": state.get("last_rendered_at"),
            "default_timeout_seconds": settings.get("default_timeout_seconds"),
            "time_remaining_seconds": self._time_remaining_seconds(state.get("display_expires_at")),
            "hardware": self.display_service.display_manager.get_status(),
            "fit_cache": self.display_service.cache_info(),
            "last_fit_ms": self.display_service.last_fit_ms,
            "last_decode": self.display_service.last_decode,
            "last_compute": self.display_service.display_manager.renderer.last_compute,
            "navigation": self.navigation.status(),
            "buttons": self.buttons.status(),
            "preload": self.preload,
        }

    def reconcile_state(self):
        with self.lock:
            state = self.playback_repo.get_state()
            updates = {}

            active_queue_item_id = state.get("active_queue_item_id")
            if active_queue_item_id and not self.queue_repo.get_item(active_queue_item_id):
                updates["active_queue_item_id"] = None

            preview_queue_item_id = state.get("preview_queue_item_id")
            if preview_queue_item_id and not self.queue_repo.get_item(preview_queue_item_id):
                updates["preview_queue_item_id"] = None

            active_asset_id = state.get("active_asset_id")
            if active_asset_id and not self.display_service.assets_repo.get_asset(active_asset_id):
                updates["active_asset_id"] = None
                updates["active_queue_item_id"] = None
                updates["display_started_at"] = None
                updates["display_expires_at"] = None

            preview_asset_id = state.get("preview_asset_id")
            if preview_asset_id and not self.display_service.assets_repo.get_asset(preview_asset_id):
                updates["preview_asset_id"] = None
                updates["preview_queue_item_id"] = None

            resolved_preview_asset_id = updates.get("preview_asset_id", preview_asset_id)
            resolved_active_asset_id = updates.get("active_asset_id", active_asset_id)
            resolved_mode = state.get("mode")

            if resolved_preview_asset_id:
                resolved_mode = "preview"
            elif resolved_active_asset_id:
                resolved_mode = self._active_mode(state)
            else:
                resolved_mode = "idle"
                for key in ("display_started_at", "display_expires_at"):
                    if state.get(key) is not None:
                        updates[key] = None

            if resolved_mode != state.get("mode"):
                updates["mode"] = resolved_mode

            if updates:
                updates["updated_at"] = utcnow_iso()
                return self.playback_repo.update_state(updates)
            return state

    def _commit_directions(self, directions, preserve_preview: bool = False):
        with self.lock:
            existing_state = self.playback_repo.get_state()
            target = self._resolve_navigation_target(directions)
            if preserve_preview and existing_state.get("preview_queue_item_id") == target["id"]:
                preserve_preview = False
            render_result = self.display_service.render_asset(
                target["asset_id"],
                fit_mode=target.get("fit_mode", "cover"),
                background_mode=target.get("background_mode", "blur"),
                background_color=target.get("background_color"),
            )
            now = datetime.now(timezone.utc)
            timeout_seconds = self._resolve_timeout(target.get("queue_item_id"))
            state = self.playback_repo.update_state(
                {
                    "active_queue_item_id": target.get("queue_item_id"),
                    "active_asset_id": target["asset_id"],
                    "preview_queue_item_id": (
                        existing_state.get("preview_queue_item_id") if preserve_preview else None
                    ),
                    "preview_asset_id": (
                        existing_state.get("preview_asset_id") if preserve_preview else None
                    ),
                    "mode": "preview" if preserve_preview and existing_state.get("preview_asset_id") else "displaying",
                    "display_started_at": now.isoformat(),
                    "display_expires_at": self._future_iso(now, timeout_seconds),
                    "last_image_hash": render_result["image_hash"],
                    "last_rendered_at": utcnow_iso(),
                    "updated_at": utcnow_iso(),
                }
            )
            self.wake_event.set()
            return state

    def _resolve_preview_target(self, queue_item_id=None, asset_id=None, direction=None):
        if any(v is not None and not isinstance(v, str) for v in (asset_id, queue_item_id, direction)):
            raise ValueError("Invalid preview selection")
        if asset_id:
            self.queue_service.require_asset(asset_id)
            return {"asset_id": asset_id}
        if queue_item_id:
            item = self.queue_repo.get_item(queue_item_id)
            if not item:
                raise ValueError(f"Queue item '{queue_item_id}' does not exist")
            item["queue_item_id"] = item["id"]
            return item
        if direction in ("next", "previous"):
            return self._resolve_navigation_target([direction], preview=True)
        raise ValueError("One of queue_item_id, asset_id, or direction is required")

    def _resolve_navigation_target(self, directions, preview: bool = False):
        queue = self.queue_repo.list_items()
        items = [item for item in queue if item["enabled"]]
        if not items:
            raise ValueError("Queue is empty")

        settings = self.playback_repo.get_settings()
        state = self.playback_repo.get_state()
        state_key = "preview_queue_item_id" if preview and state.get("preview_queue_item_id") else "active_queue_item_id"
        current_id = state.get(state_key) or state.get("active_queue_item_id")
        current_asset = (state.get("preview_asset_id") if preview else None) or state.get("active_asset_id")
        # A disabled photo can still be live. Step from its actual position,
        # skipping disabled entries in both directions.
        positions = {item["id"]: item["position"] for item in queue}
        enabled = [item["position"] for item in items]
        for direction in directions:
            if settings["shuffle_enabled"] and direction == "next":
                different = [item for item in items if item["asset_id"] != current_asset]
                item = random.choice(different or [item for item in items if item["id"] != current_id] or items)
            elif current_id not in positions:
                item = items[0] if direction == "next" else items[-1]
            else:
                position = positions[current_id]
                index = bisect_right(enabled, position) if direction == "next" else bisect_left(enabled, position) - 1
                index = index % len(items) if settings["loop_enabled"] else max(0, min(index, len(items) - 1))
                item = items[index]
            current_id, current_asset = item["id"], item["asset_id"]
        return {**item, "queue_item_id": item["id"]}

    def _resolve_timeout(self, queue_item_id: str | None) -> int:
        if queue_item_id:
            item = self.queue_repo.get_item(queue_item_id)
            if item and item.get("timeout_seconds_override"):
                return int(item["timeout_seconds_override"])
        settings = self.playback_repo.get_settings()
        return int(settings["default_timeout_seconds"])

    def _future_iso(self, now: datetime, timeout_seconds: int) -> str:
        return datetime.fromtimestamp(now.timestamp() + timeout_seconds, tz=timezone.utc).isoformat()

    def _time_remaining_seconds(self, expires_at_iso: str | None):
        if not expires_at_iso:
            return None
        expires_at = datetime.fromisoformat(expires_at_iso)
        remaining = int((expires_at - datetime.now(timezone.utc)).total_seconds())
        return max(0, remaining)

    def _prepare_next(self, target):
        start = monotonic()
        try:
            self.display_service.preload(target)
            self.preload = {"state": "ready", "ms": round((monotonic() - start) * 1000)}
        except Exception:
            logger.exception("Could not prepare the next image in advance")
            self.preload = {"state": "failed"}

    def _maybe_preload(self, remaining, state, settings):
        # Warm one predictable frame near its deadline. The actual render
        # still resolves the target and settings again, including saved crops.
        if not (20 < remaining <= 60) or settings["shuffle_enabled"] or state["mode"] != "displaying":
            return
        if self._preload_expiry == state["display_expires_at"] or not self.display_service.display_manager.display.spectra6:
            return
        if self._preloader and self._preloader.is_alive():
            return
        self._preload_expiry = state["display_expires_at"]
        try:
            target = self._resolve_navigation_target(["next"])
        except ValueError:
            return
        if target["id"] == state["active_queue_item_id"]:
            return
        if not settings["loop_enabled"] and self._at_end(state, target):
            return
        self.preload = {"state": "preparing"}
        self._preloader = threading.Thread(target=self._prepare_next, args=(target,), name="inky-preload", daemon=True)
        self._preloader.start()

    def _at_end(self, state, target):
        current_id = state.get("active_queue_item_id")
        current = self.queue_repo.get_item(current_id) if current_id else None
        return bool(current and current["position"] >= target["position"])

    def _end_timer(self, state):
        mode = "preview" if state.get("preview_asset_id") else ("paused" if state.get("active_asset_id") else "idle")
        self.playback_repo.update_state({
            "mode": mode, "display_expires_at": None, "updated_at": utcnow_iso(),
        })

    def _run_loop(self):
        try:
            self._process_playback()
        finally:
            self.navigation.close()

    def _process_playback(self):
        delay = 0
        while not self.stop_event.is_set():
            self.wake_event.wait(timeout=delay)
            # Edits and button presses signal the event. Recheck the wall clock
            # at least once a minute to cope with time synchronisation on boot.
            delay = 60
            self.wake_event.clear()
            if self.stop_event.is_set():
                break
            with self.lock:
                if self.stop_event.is_set():
                    break
                if self.navigation.drain_one(self._execute_actions):
                    delay = 0
                    continue
                settings = self.playback_repo.get_settings()
                state = self.playback_repo.get_state()
                if not settings["auto_advance_enabled"]:
                    continue
                if state.get("mode") == "paused" or not state.get("display_expires_at"):
                    continue
                expires_at = datetime.fromisoformat(state["display_expires_at"])
                remaining = (expires_at - datetime.now(timezone.utc)).total_seconds()
                if remaining > 0:
                    delay = min(60, remaining - 60 if remaining > 60 else remaining)
                    self._maybe_preload(remaining, state, settings)
                else:
                    try:
                        if not settings["loop_enabled"] and not settings["shuffle_enabled"]:
                            enabled = self.queue_repo.list_items(enabled_only=True)
                            if not enabled or self._at_end(state, enabled[-1]):
                                self._end_timer(state)
                                continue
                        self._commit_directions(["next"], preserve_preview=bool(state.get("preview_asset_id")))
                    except ValueError:
                        # An empty queue cannot erase the image on e-paper.
                        self._end_timer(state)
                    except Exception:
                        logger.exception("Failed to auto-advance playback")
                        self._end_timer(state)

    def _resolve_render_target(self, asset_id: str, queue_item_id: str | None):
        if queue_item_id:
            item = self.queue_repo.get_item(queue_item_id)
            if not item:
                raise ValueError(f"Queue item '{queue_item_id}' does not exist")
            item["queue_item_id"] = item["id"]
            return item
        return {"asset_id": asset_id}

    def _matches_active_target(self, state: dict, target: dict) -> bool:
        active_asset_id = state.get("active_asset_id")
        active_queue_item_id = state.get("active_queue_item_id")
        target_queue_item_id = target.get("queue_item_id")
        if target_queue_item_id:
            return target_queue_item_id == active_queue_item_id
        return bool(active_asset_id) and target["asset_id"] == active_asset_id

    def _active_mode(self, state: dict) -> str:
        if not state.get("active_asset_id"):
            return "idle"
        return "paused" if state.get("mode") == "paused" or not state.get("display_expires_at") else "displaying"

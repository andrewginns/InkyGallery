import io
import threading
import time
from datetime import datetime, timedelta, timezone

import pytest
from PIL import Image

from display.buttons import ImpressionButtons
from services.navigation import Navigation


def populate(client, n=4):
    files = []
    for index in range(n):
        payload = io.BytesIO()
        Image.new("RGB", (48, 80), (index * 50, 120, 230)).save(payload, "PNG")
        payload.seek(0)
        files.append((payload, f"photo-{index}.png"))
    response = client.post("/api/assets", data={"files[]": files, "auto_add_to_queue": "true"})
    assert response.status_code == 201, response.json
    return [row["id"] for row in response.json["created"]]


def wait_until(assertion, timeout=6):
    end = time.monotonic() + timeout
    while not assertion():
        if time.monotonic() > end:
            pytest.fail("Playback did not reach the expected state")
        time.sleep(0.02)


def test_debounce_uses_event_timestamps_and_independent_pins():
    actions = []
    buttons = ImpressionButtons(actions.append, threading.Event())
    for pin, ms in [(5, 0), (5, 40), (6, 41), (6, 78), (16, 87), (24, 130), (6, 225)]:
        buttons.on_press(pin, ms * 1_000_000)
    assert actions == ["previous", "next", "pause", "resume", "next"]


def test_pending_presses_resolve_once_after_successful_refresh(client, app, monkeypatch):
    ids = populate(client)
    start, release = threading.Event(), threading.Event()
    writes = []
    ctrl = app.extensions["playback_controller"]

    def display(asset_id, **kwargs):
        writes.append(asset_id)
        start.set()
        assert release.wait(8)
        return {"image_hash": asset_id}

    monkeypatch.setattr(ctrl.display_service, "render_asset", display)
    first = ctrl.navigation.submit("next")
    try:
        assert start.wait(5)
        second = ctrl.navigation.submit("next")
        third = ctrl.navigation.submit("next")
        assert ctrl.navigation.status()["pending"] == 2
        assert client.get("/api/playback").json["state"]["active_asset_id"] is None
        assert not second.done()
    finally:
        release.set()
    assert first.result(timeout=5)["active_asset_id"] == ids[0]
    assert second.result(timeout=5) == third.result(timeout=5)
    assert third.result()["active_asset_id"] == ids[2]
    assert writes == [ids[0], ids[2]]
    history = client.get("/api/display/status").json["navigation"]["recent"]
    assert [r["status"] for r in history] == ["complete", "replaced", "complete"]


def test_batch_clamps_each_step_and_preserves_pause_and_resume(app, client, monkeypatch):
    ids = populate(client)
    ctrl = app.extensions["playback_controller"]
    monkeypatch.setattr(ctrl.display_service, "render_asset", lambda asset_id, **kw: {"image_hash": asset_id})
    ctrl.update_settings({"loop_enabled": False, "auto_advance_enabled": False})
    assert ctrl.next()["active_asset_id"] == ids[0]
    with ctrl.lock:
        pending = [ctrl.navigation.submit(cmd) for cmd in ["previous", "next", "pause", "resume", "previous"]]
    states = [future.result(timeout=5) for future in pending]
    assert [s["active_asset_id"] for s in states] == [ids[1], ids[1], ids[1], ids[1], ids[0]]
    assert states[2]["mode"] == "paused" and states[2]["display_expires_at"] is None
    assert states[3]["mode"] == "displaying"


def test_failed_batch_leaves_active_photo_and_wakes_every_waiter(client, app, monkeypatch):
    ids = populate(client)
    ctrl = app.extensions["playback_controller"]
    assert ctrl.next()["active_asset_id"] == ids[0]
    before = ctrl.playback_repo.get_state()

    def fail(*args, **kwargs):
        raise RuntimeError("Busy timeout")

    monkeypatch.setattr(ctrl.display_service, "render_asset", fail)
    with ctrl.lock:
        queued = [ctrl.navigation.submit("next") for _ in range(3)]
    for future in queued:
        with pytest.raises(RuntimeError, match="Busy timeout"):
            future.result(timeout=5)
    assert ctrl.playback_repo.get_state() == before
    assert ctrl.navigation.status()["recent"][-1]["status"] == "failed"
    assert ctrl.pause()["mode"] == "paused"


def test_preload_does_not_commit_or_reuse_stale_settings(client, app, monkeypatch):
    ids = populate(client)
    ctrl = app.extensions["playback_controller"]
    assert ctrl.next()["active_asset_id"] == ids[0]
    service = ctrl.display_service
    manager = service.display_manager
    # Enable only the preload predicate, keeping physical output disabled.
    monkeypatch.setattr(type(manager.display), "spectra6", property(lambda _: True))
    expiry = (datetime.now(timezone.utc) + timedelta(seconds=51)).isoformat()
    before = ctrl.playback_repo.update_state({"display_expires_at": expiry})
    digest = manager.current_image_path.read_bytes()
    ctrl.wake_event.set()
    wait_until(lambda: ctrl.preload["state"] == "ready")
    assert manager.current_image_path.read_bytes() == digest
    assert manager.display.writes == 0
    assert ctrl.playback_repo.get_state() == before
    stats = manager.renderer.cache_info()
    hits = service.cache_info()["hits"]
    service.device_settings_service.update_settings({"image_settings": {"brightness": 0.6}})
    assert ctrl.next()["active_asset_id"] == ids[1]
    assert service.cache_info()["hits"] == hits + 1
    assert manager.renderer.cache_info()["misses"] == stats["misses"] + 1


def test_stop_clears_pending_actions_and_rejects_new_ones():
    navigation = Navigation(lambda: None)
    actions = [navigation.submit("next") for _ in range(32)]
    with pytest.raises(RuntimeError):
        navigation.submit("next")
    navigation.close()
    for future in actions:
        with pytest.raises(RuntimeError):
            future.result(timeout=0.1)
    with pytest.raises(RuntimeError):
        navigation.submit("next")


def test_navigation_continues_from_a_disabled_live_item(app, client, monkeypatch):
    ids = populate(client)
    ctrl = app.extensions["playback_controller"]
    monkeypatch.setattr(ctrl.display_service, "render_asset", lambda asset_id, **kw: {"image_hash": asset_id})
    ctrl.next()
    second = ctrl.next()
    assert second["active_asset_id"] == ids[1]
    path = "/api/queue/items/" + second["active_queue_item_id"]
    assert client.patch(path, json={"enabled": False}).status_code == 200
    assert ctrl._resolve_navigation_target(["previous"])["asset_id"] == ids[0]
    assert ctrl.next()["active_asset_id"] == ids[2]
    assert ctrl.previous()["active_asset_id"] == ids[0]


def test_no_enabled_photos_at_expiry_keeps_live_photo_and_preview(app, client, monkeypatch):
    ids = populate(client, 2)
    ctrl = app.extensions["playback_controller"]
    live = ctrl.next()
    ctrl.preview(asset_id=ids[1])
    for item in ctrl.queue_repo.list_items():
        ctrl.queue_repo.update_item(item["id"], {"enabled": 0})
    writes = []
    monkeypatch.setattr(ctrl.display_service, "render_asset", lambda *args, **kw: writes.append(args))
    ctrl.playback_repo.update_state({"display_expires_at": "2001-01-01T00:00:00+00:00"})
    ctrl.wake_event.set()
    wait_until(lambda: ctrl.playback_repo.get_state()["display_expires_at"] is None)
    state = ctrl.playback_repo.get_state()
    assert state["mode"] == "preview"
    assert state["active_asset_id"] == live["active_asset_id"]
    assert state["preview_asset_id"] == ids[1]
    assert writes == []


def test_cancel_preview_preserves_active_timer_without_queue_entry(app, client):
    ids = populate(client, 2)
    ctrl = app.extensions["playback_controller"]
    live = ctrl.next()
    client.delete("/api/queue/items/" + live["active_queue_item_id"])
    ctrl.preview(asset_id=ids[1])
    stale = client.delete("/api/playback/preview", json={"expected": {"asset_id": ids[0], "queue_item_id": None}})
    assert stale.status_code == 409
    cancelled = client.delete("/api/playback/preview", json={"expected": {"asset_id": ids[1], "queue_item_id": None}})
    assert cancelled.status_code == 200
    for key in ("active_asset_id", "display_expires_at", "last_rendered_at", "mode"):
        assert cancelled.json[key] == live[key]
    assert cancelled.json["preview_asset_id"] is None


def test_timer_reaching_current_preview_returns_to_live(app, client, monkeypatch):
    populate(client)
    ctrl = app.extensions["playback_controller"]
    monkeypatch.setattr(ctrl.display_service, "render_asset", lambda asset_id, **kw: {"image_hash": asset_id})
    ctrl.next()
    selected = ctrl.preview(direction="next")
    ctrl.playback_repo.update_state({"display_expires_at": "2001-01-01T00:00:00+00:00"})
    ctrl.wake_event.set()
    wait_until(lambda: ctrl.playback_repo.get_state()["active_asset_id"] == selected["preview_asset_id"])
    state = ctrl.playback_repo.get_state()
    assert state["mode"] == "displaying"
    assert state["preview_asset_id"] is None and state["preview_queue_item_id"] is None

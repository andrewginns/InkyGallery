import io
from contextlib import contextmanager

import pytest
from PIL import Image


def seed(client, n=3):
    files = []
    for i in range(n):
        buffer = io.BytesIO()
        Image.new("RGB", (60, 100), (i, 120, 220)).save(buffer, "PNG")
        buffer.seek(0)
        files.append((buffer, f"row-{i}.png"))
    result = client.post("/api/assets", data={"files[]": files})
    assert result.status_code == 201
    return [item["id"] for item in result.json["created"]]


def test_apply_now_failure_leaves_queue_and_timer_unchanged(client, app, monkeypatch):
    first, second, third = seed(client)
    client.post("/api/queue/items", json={"asset_ids": [first, second]})
    assert client.post("/api/playback/next").status_code == 200
    original = client.get("/api/queue").json
    repo = app.extensions["playback_repo"]
    before = repo.get_state()

    def fail(*args, **kwargs):
        raise RuntimeError("display offline")

    monkeypatch.setattr(app.extensions["display_service"], "render_asset", fail)
    response = client.post("/api/queue/apply-now", json={"asset_id": third})
    assert response.status_code == 503
    assert repo.get_state() == before
    assert client.get("/api/queue").json == original


def test_failed_batch_leaves_queue_empty(client):
    first, second, third = seed(client)
    response = client.post("/api/queue/items", json={"asset_ids": [first, second, "missing", third]})
    assert response.status_code == 400
    assert client.get("/api/queue").json["items"] == []


def test_stale_selection_preserves_valid_assets(client, app):
    ids = seed(client)
    client.post("/api/queue/items", json={"asset_ids": ids})
    store = app.extensions["media_store"]
    before = client.get("/api/queue").json
    response = client.post("/api/assets/bulk-delete", json={"asset_ids": [ids[0], "removed"]})
    assert response.status_code == 400
    assert client.get("/api/queue").json == before
    assert all((store.original_dir(key) / "source").exists() for key in ids)
    assert client.post("/api/assets/bulk-delete", json={"asset_ids": ids[:2]}).status_code == 200
    assert len(client.get("/api/assets").json["items"]) == 1
    assert [row["position"] for row in client.get("/api/queue").json["items"]] == [0]
    assert all(not store.original_dir(key).exists() and not store.thumbnails_dir_for_asset(key).exists()
               for key in ids[:2])


@pytest.mark.parametrize("method,route,data", [
    ("patch", "playback", {"default_timeout_seconds": 3.25}),
    ("patch", "playback", {"default_timeout_seconds": None}),
    ("patch", "playback", {"shuffle_enabled": "false"}),
    ("post", "queue/items", {"asset_ids": ["missing"], "initial_settings": {"timeout_seconds_override": {}}}),
    ("post", "queue/reorder", {"ordered_queue_item_ids": [[]]}),
    ("post", "playback/preview", ["no target"]),
    ("patch", "settings", ["invalid"]),
])
def test_invalid_types_return_json_without_side_effects(client, method, route, data):
    before = client.get("/api/playback").json
    response = getattr(client, method)("/api/" + route, json=data)
    assert response.status_code == 400 and response.is_json
    assert client.get("/api/playback").json == before


def test_page_matches_detail_in_constant_query_count(client, app, monkeypatch):
    ids = seed(client, 12)
    crop = {"x": 0.1, "y": 0.1, "width": 0.8, "height": 0.8}
    assert client.put("/api/assets/" + ids[1] + "/crop", json=crop).status_code == 200
    assert client.patch("/api/assets/" + ids[3], json={"favorite": True}).status_code == 200
    db = app.extensions["database"]
    real = db.connection
    queries = []

    @contextmanager
    def trace(*args, **kwargs):
        with real(*args, **kwargs) as conn:
            conn.set_trace_callback(queries.append)
            yield conn

    monkeypatch.setattr(db, "connection", trace)
    rows = client.get("/api/assets").json["items"]
    assert len(rows) == len(ids)
    assert len([q for q in queries if q.lstrip().startswith("SELECT")]) <= 3
    for row in rows:
        assert row == client.get("/api/assets/" + row["id"]).json


def test_snapshot_tracks_committed_catalog_changes(client):
    before = client.get("/api/snapshot")
    assert before.cache_control.no_store
    revision = before.json["catalog_revision"]
    ids = seed(client)
    created = client.get("/api/snapshot").json
    assert created["catalog_revision"] != revision
    good = client.post("/api/queue/items", json={"asset_ids": ids})
    assert good.status_code == 201
    queued = client.get("/api/snapshot").json
    assert queued["catalog_revision"] != created["catalog_revision"]
    assert client.post("/api/playback/next").status_code == 200
    assert client.post("/api/queue/items", json={"asset_ids": ["invalid"]}).status_code == 400
    after = client.get("/api/snapshot").json
    assert after["catalog_revision"] == queued["catalog_revision"]
    assert after["device_settings"] == client.get("/api/device/settings").json
    assert after["playback"]["state"]["active_asset_id"] == after["display_status"]["active_asset_id"] == ids[0]
    assert after["display_status"]["current_image_hash"] == after["playback"]["state"]["last_image_hash"]


def test_fitted_web_image_uses_actual_crop_background_and_private_validation(client, app):
    buf = io.BytesIO()
    original = Image.new("RGB", (1200, 1000), "red")
    original.paste("blue", (600, 0, 1200, 1000))
    original.save(buf, "PNG")
    buf.seek(0)
    result = client.post("/api/assets", data={"files[]": (buf, "wide.png")})
    asset = result.json["created"][0]
    item = client.post("/api/queue/items", json={"asset_ids": [asset["id"]]}).json["items"][0]
    path = "/api/queue/items/" + item["id"]
    url = path + "/fitted-image"
    before = app.extensions["playback_repo"].get_state()
    first = client.get(url)
    assert first.status_code == 200 and first.mimetype == "image/jpeg"
    assert first.cache_control.private and first.cache_control.no_cache
    etag = {"If-None-Match": first.headers["ETag"]}
    assert client.get(url, headers=etag).status_code == 304
    assert client.put("/api/assets/" + asset["id"] + "/crop",
                      json={"x": 0.5, "y": 0, "width": 0.5, "height": 1}).status_code == 200
    cropped = client.get(url, headers=etag)
    assert cropped.status_code == 200
    with Image.open(io.BytesIO(cropped.data)) as image:
        assert image.size == (480, 800)
        assert image.getpixel((10, 400))[2] > 245
    assert client.patch(path, json={"fit_mode": "contain", "background_mode": "solid",
                                    "background_color": "#00ff00"}).status_code == 200
    padded = client.get(url, headers={"If-None-Match": cropped.headers["ETag"]})
    with Image.open(io.BytesIO(padded.data)) as image:
        assert image.getpixel((10, 10))[1] > 245
        assert image.getpixel((10, 400))[0] > 245
    assert app.extensions["playback_repo"].get_state() == before
    assert app.extensions["display_service"].display_manager.display.writes == 0
    assert client.get("/api/queue/items/removed/fitted-image").status_code == 404


def test_stale_phone_cannot_apply_another_preview_or_redraw_a_new_photo(client, app):
    ids = seed(client)
    items = client.post("/api/queue/items", json={"asset_ids": ids}).json["items"]
    client.post("/api/playback/next")
    active, selected, newer = [
        {"asset_id": item["asset_id"], "queue_item_id": item["id"]} for item in items
    ]
    for item in (selected, newer):
        response = client.post("/api/playback/preview", json={"queue_item_id": item["queue_item_id"]})
        assert response.status_code == 200

    repo = app.extensions["playback_repo"]
    display = app.extensions["display_service"].display_manager.display
    before = repo.get_state()
    writes = display.writes
    for endpoint, target in (
        ("display/preview", selected),
        ("playback/apply", selected),
        ("playback/apply", {**newer, "queue_item_id": None}),
        ("playback/rerender-active", selected),
    ):
        response = client.post("/api/" + endpoint, json={"expected": target})
        assert response.status_code == 409
        assert "changed" in response.json["error"]
        assert repo.get_state() == before and display.writes == writes

    assert client.post("/api/display/preview", json={"expected": newer}).mimetype == "image/png"
    assert client.post("/api/playback/apply", json={"expected": newer}).status_code == 200
    after = repo.get_state()
    assert after["active_asset_id"] == ids[2]
    response = client.post("/api/playback/rerender-active", json={"expected": active, "force": True})
    assert response.status_code == 409
    assert repo.get_state() == after
    assert client.post("/api/playback/rerender-active", json={"expected": newer}).status_code == 200


@pytest.mark.parametrize("target", [None, [], {}, {"asset_id": "only"}, {"asset_id": 3, "queue_item_id": None}])
def test_expected_target_must_identify_both_photo_and_queue_position(client, target):
    for route in ("playback/apply", "playback/rerender-active", "display/preview"):
        result = client.post("/api/" + route, json={"expected": target})
        assert result.status_code == 400
        assert "expected" in result.json["error"]


def test_cover_crop_accepts_six_times_zoom_on_a_panorama(client):
    buf = io.BytesIO()
    Image.new("RGB", (1200, 400), "navy").save(buf, "PNG")
    buf.seek(0)
    asset = client.post("/api/assets", data={"files[]": (buf, "wide.png")}).json["created"][0]
    path = "/api/assets/" + asset["id"] + "/crop"
    # The full-height portrait crop covers one fifth of the source width.
    crop = {"x": 0.25, "y": 0.5, "width": 0.2 / 6, "height": 1 / 6}
    assert client.put(path, json=crop).status_code == 200
    tiny = {**crop, "width": 0.2 / 25, "height": 1 / 25}
    assert client.put(path, json=tiny).status_code == 400
    assert client.get(path).json["crop_profile"]["width"] == crop["width"]


def test_queue_order_and_selected_sort_mode_commit_together(client, app, monkeypatch):
    ids = seed(client)
    items = client.post("/api/queue/items", json={"asset_ids": ids}).json["items"]
    response = client.post("/api/queue/sort", json={"sort_mode": "name_desc"})
    assert response.status_code == 200
    assert response.json["playback_settings"]["queue_sort_mode"] == "name_desc"
    assert client.get("/api/playback").json["settings"]["queue_sort_mode"] == "name_desc"
    manual = [item["id"] for item in reversed(response.json["items"])]
    assert len(items) == len(manual)
    repo = app.extensions["playback_repo"]
    before = client.get("/api/queue").json

    def fail(_):
        raise ValueError("Simulated settings failure")

    with monkeypatch.context() as patch:
        patch.setattr(repo, "update_settings", fail)
        result = client.post("/api/queue/reorder", json={"ordered_queue_item_ids": manual})
        assert result.status_code == 400
        assert client.get("/api/queue").json == before

    result = client.post("/api/queue/reorder", json={"ordered_queue_item_ids": manual})
    assert [item["id"] for item in result.json["items"]] == manual
    assert result.json["playback_settings"]["queue_sort_mode"] == "manual"
    assert client.get("/api/playback").json["settings"]["queue_sort_mode"] == "manual"


def test_partial_settings_preserve_other_devices_edits(client):
    assert client.patch("/api/device/settings", json={"image_settings": {"brightness": 1.15}}).status_code == 200
    assert client.patch("/api/playback", json={"shuffle_enabled": True}).status_code == 200
    result = client.patch("/api/settings", json={
        "device_settings": {"image_settings": {"saturation": 0.9}},
        "playback_settings": {"loop_enabled": False},
    })
    image = result.json["device_settings"]["image_settings"]
    playback = result.json["playback_settings"]
    assert image["brightness"] == 1.15 and image["saturation"] == 0.9
    assert playback["shuffle_enabled"] is True and playback["loop_enabled"] is False


def test_invalid_device_fields_and_out_of_range_cursor_return_json(client):
    settings = client.get("/api/device/settings").json
    for data in ({"time_format": []}, {"timezone": {}}, {"timezone": ""}):
        response = client.patch("/api/device/settings", json=data)
        assert response.status_code == 400 and response.is_json
    for data in ({"playback_settings": []}, {"device_settings": None}):
        assert client.patch("/api/settings", json=data).status_code == 400
    assert client.get("/api/device/settings").json == settings
    response = client.get("/api/assets?cursor=9223372036854775808")
    assert response.status_code == 400 and response.is_json

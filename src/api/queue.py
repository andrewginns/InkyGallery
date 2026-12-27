import io
import json

from flask import Blueprint, Response, jsonify, request, send_file
from werkzeug.http import generate_etag


def create_queue_blueprint(queue_service, playback_controller):
    blueprint = Blueprint("queue_api", __name__)

    @blueprint.get("/api/queue")
    def get_queue():
        return jsonify(queue_service.list_queue())

    @blueprint.get("/api/queue/items/<queue_item_id>/fitted-image")
    def fitted_image(queue_item_id: str):
        """Return the portrait photo as fitted, before enhancement or ink simulation."""
        display = playback_controller.display_service
        item = queue_service.queue_repo.get_item(queue_item_id)
        if not item:
            return jsonify({"error": "Queue item not found"}), 404
        crop = display.assets_repo.get_crop_profile(item["asset_id"]) if item["fit_mode"] == "cover" else None
        tag = generate_etag(json.dumps([
            "fitted-jpeg-v1", item["asset_id"], item["fit_mode"], item["background_mode"],
            item["background_color"], display.get_display_dimensions(), crop,
        ], sort_keys=True).encode())
        if request.if_none_match.contains(tag):
            response = Response(status=304)
        else:
            try:
                image = display.fit_item(item)
            except (ValueError, RuntimeError):
                return jsonify({"error": "Could not load this photo"}), 503
            output = io.BytesIO()
            image.save(output, "JPEG", quality=91, subsampling=0)
            output.seek(0)
            response = send_file(output, mimetype="image/jpeg", conditional=False)
        response.set_etag(tag)
        response.cache_control.private = True
        response.cache_control.no_cache = True
        return response

    @blueprint.post("/api/queue/items")
    def add_queue_items():
        data = request.get_json(force=True, silent=True) or {}
        asset_ids = data.get("asset_ids", [])
        if not isinstance(asset_ids, list) or not asset_ids:
            return jsonify({"error": "asset_ids must be a non-empty list"}), 400
        try:
            result = queue_service.add_assets(asset_ids, data.get("initial_settings"))
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        playback_controller.reconcile_state()
        playback_controller.wake_event.set()
        return jsonify(result), 201

    @blueprint.patch("/api/queue/items/<queue_item_id>")
    def patch_queue_item(queue_item_id: str):
        try:
            item = queue_service.update_item(queue_item_id, request.get_json(force=True, silent=True) or {})
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        if not item:
            return jsonify({"error": "Queue item not found"}), 404
        playback_controller.reconcile_state()
        playback_controller.wake_event.set()
        return jsonify(item)

    @blueprint.delete("/api/queue/items/<queue_item_id>")
    def delete_queue_item(queue_item_id: str):
        with playback_controller.lock:
            deleted = queue_service.delete_item(queue_item_id)
            if not deleted:
                return jsonify({"error": "Queue item not found"}), 404
            playback_controller.reconcile_state()
        playback_controller.wake_event.set()
        return jsonify({"success": True})

    @blueprint.post("/api/queue/reorder")
    def reorder_queue():
        data = request.get_json(force=True, silent=True) or {}
        ordered_ids = data.get("ordered_queue_item_ids", [])
        if not isinstance(ordered_ids, list) or not ordered_ids:
            return jsonify({"error": "ordered_queue_item_ids must be a non-empty list"}), 400
        try:
            result = queue_service.reorder(ordered_ids)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        playback_controller.wake_event.set()
        return jsonify(result)

    @blueprint.post("/api/queue/sort")
    def sort_queue():
        data = request.get_json(force=True, silent=True) or {}
        try:
            result = queue_service.sort(data.get("sort_mode", "manual"))
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        playback_controller.wake_event.set()
        return jsonify(result)

    @blueprint.post("/api/queue/apply-now")
    def apply_now():
        data = request.get_json(force=True, silent=True) or {}
        asset_id = data.get("asset_id")
        if not asset_id or not isinstance(asset_id, str):
            return jsonify({"error": "asset_id must be provided"}), 400
        try:
            result = playback_controller.apply_asset_now(
                asset_id=asset_id,
                initial_settings=data.get("initial_settings"),
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        except RuntimeError as exc:
            return jsonify({"error": str(exc)}), 503
        return jsonify(result), 201

    return blueprint

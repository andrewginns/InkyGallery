from flask import Blueprint, jsonify, request

from api.selection import expected_selection


def create_playback_blueprint(playback_controller):
    blueprint = Blueprint("playback_api", __name__)

    @blueprint.get("/api/playback")
    def get_playback():
        return jsonify(playback_controller.get_payload())

    @blueprint.patch("/api/playback")
    def patch_playback():
        try:
            settings = playback_controller.update_settings(request.get_json(force=True, silent=True) or {})
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(settings)

    @blueprint.post("/api/playback/preview")
    def preview_playback():
        data = request.get_json(force=True, silent=True) or {}
        try:
            state = playback_controller.preview(
                queue_item_id=data.get("queue_item_id"),
                asset_id=data.get("asset_id"),
                direction=data.get("direction"),
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(state)

    @blueprint.delete("/api/playback/preview")
    def cancel_preview():
        data = request.get_json(silent=True) if request.data else {}
        if not isinstance(data, dict):
            return jsonify({"error": "Expected a JSON object"}), 400
        try:
            state = playback_controller.cancel_preview(expected=expected_selection(data))
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        return jsonify(state)

    @blueprint.post("/api/playback/apply")
    def apply_preview():
        try:
            data = request.get_json(force=True, silent=True) or {}
            state = playback_controller.apply_preview(expected=expected_selection(data))
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        except RuntimeError as exc:
            return jsonify({"error": str(exc)}), 503
        return jsonify(state)

    @blueprint.post("/api/playback/rerender-active")
    def rerender_active():
        data = request.get_json(silent=True) if request.data else {}
        if not isinstance(data, dict) or not isinstance(data.get("force", False), bool):
            return jsonify({"error": "force must be a boolean"}), 400
        try:
            state = playback_controller.rerender_active(
                force=data.get("force", False), expected=expected_selection(data)
            )
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        except RuntimeError as exc:
            return jsonify({"error": str(exc)}), 503
        return jsonify(state)

    @blueprint.post("/api/playback/next")
    def next_item():
        try:
            state = playback_controller.next()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        except RuntimeError as exc:
            return jsonify({"error": str(exc)}), 503
        return jsonify(state)

    @blueprint.post("/api/playback/previous")
    def previous_item():
        try:
            state = playback_controller.previous()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        except RuntimeError as exc:
            return jsonify({"error": str(exc)}), 503
        return jsonify(state)

    @blueprint.post("/api/playback/pause")
    def pause():
        try:
            return jsonify(playback_controller.pause())
        except RuntimeError as exc:
            return jsonify({"error": str(exc)}), 503

    @blueprint.post("/api/playback/resume")
    def resume():
        try:
            state = playback_controller.resume()
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        except RuntimeError as exc:
            return jsonify({"error": str(exc)}), 503
        return jsonify(state)

    return blueprint

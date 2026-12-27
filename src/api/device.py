import io

from flask import Blueprint, current_app, jsonify, request, send_file

from api.selection import expected_selection


def create_device_blueprint(device_settings_service, playback_controller, media_store):
    blueprint = Blueprint("device_api", __name__)

    @blueprint.get("/api/device/settings")
    def get_device_settings():
        return jsonify(device_settings_service.get_settings())

    @blueprint.patch("/api/device/settings")
    def patch_device_settings():
        data = request.get_json(force=True, silent=True) or {}
        try:
            settings = device_settings_service.update_settings(data)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        playback_controller.wake_event.set()
        return jsonify(settings)

    @blueprint.patch("/api/settings")
    def patch_app_settings():
        with device_settings_service.lock:
            return save_combined_settings()

    def save_combined_settings():
        data = request.get_json(force=True, silent=True) or {}
        device_updates = data.get("device_settings", {})
        playback_updates = data.get("playback_settings", {})
        if not isinstance(device_updates, dict) or not isinstance(playback_updates, dict):
            return jsonify({"error": "device_settings and playback_settings must be objects"}), 400

        try:
            prepared_device_updates = device_settings_service.prepare_updates_from_snapshot(device_updates)
            prepared_device_settings = device_settings_service.prepare_updated_settings(prepared_device_updates)
            prepared_playback_settings = playback_controller.prepare_settings_update(playback_updates)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400

        previous_device_settings = device_settings_service.get_settings()
        try:
            if device_updates:
                device_settings_service.save_settings(prepared_device_settings)
            saved_playback_settings = (playback_controller.commit_prepared_settings(prepared_playback_settings)
                                       if playback_updates else playback_controller.playback_repo.get_settings())
        except Exception:
            try:
                if device_updates:
                    device_settings_service.save_settings(previous_device_settings)
            except Exception:  # pragma: no cover - rollback failure is logged and surfaced by the outer error
                current_app.logger.exception("Failed to roll back device settings after combined settings save failure")
            current_app.logger.exception("Combined settings save failed")
            return jsonify({"error": "Failed to save settings"}), 500

        playback_controller.wake_event.set()
        return jsonify(
            {
                "device_settings": prepared_device_settings,
                "playback_settings": saved_playback_settings,
                "display_status": playback_controller.get_display_status(),
            }
        )

    @blueprint.get("/api/display/status")
    def display_status():
        return jsonify(playback_controller.get_display_status())

    @blueprint.post("/api/display/preview")
    def preview_display():
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or set(data) - {"image_settings", "inverted_image", "expected"}:
            return jsonify({"error": "Expected image settings only"}), 400
        try:
            target = expected_selection(data)
            updates = {key: value for key, value in data.items() if key != "expected"}
            preview = playback_controller.simulate(updates, expected=target)
        except ValueError as exc:
            return jsonify({"error": str(exc)}), 400
        except RuntimeError as exc:
            return jsonify({"error": str(exc)}), 503
        stream = io.BytesIO()
        preview.save(stream, "PNG", bits=4)
        stream.seek(0)
        response = send_file(stream, mimetype="image/png")
        response.cache_control.no_store = True
        return response

    @blueprint.get("/api/current-image")
    def get_current_image():
        if not media_store.current_image_path.exists():
            return jsonify({"error": "Current image not found"}), 404
        return send_file(media_store.current_image_path, mimetype="image/png")

    return blueprint

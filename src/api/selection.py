def expected_selection(data):
    """Old clients can omit the check. Never silently discard a malformed one."""
    if "expected" not in data:
        return None
    target = data["expected"]
    if (not isinstance(target, dict) or set(target) != {"asset_id", "queue_item_id"}
            or not isinstance(target["asset_id"], str) or not target["asset_id"]
            or (target["queue_item_id"] is not None and not isinstance(target["queue_item_id"], str))):
        raise ValueError("expected must specify an asset_id and a queue_item_id (or null)")
    return target["asset_id"], target["queue_item_id"]

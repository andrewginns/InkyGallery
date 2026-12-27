import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { getQueue, getSnapshot, listAssets } from '@/lib/api';
import {
  DEFAULT_DEVICE_SETTINGS,
  DEFAULT_PLAYBACK_SETTINGS,
  EMPTY_PLAYBACK_STATE,
} from '@/lib/app-defaults';
import { applyPlaybackPayload } from '@/lib/playback-state';
import type { Asset, DeviceSettings, DisplayStatus, PlaybackSettings, PlaybackState, QueueItem } from '@/data/types';

export function useBootstrap() {
  const [assets, setAssets] = useState<Asset[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [playbackState, setPlaybackState] = useState<PlaybackState>(EMPTY_PLAYBACK_STATE);
  const [playbackSettings, setPlaybackSettings] = useState<PlaybackSettings>(DEFAULT_PLAYBACK_SETTINGS);
  const [deviceSettings, setDeviceSettings] = useState<DeviceSettings>(DEFAULT_DEVICE_SETTINGS);
  const [displayStatus, setDisplayStatus] = useState<DisplayStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncError, setSyncError] = useState(false);
  const revision = useRef<string | null>(null);
  const current = useRef<AbortController | null>(null);

  const replaceAssetInState = (updated: Asset) => {
    setAssets((items) => items.map((item) => (item.id === updated.id ? updated : item)));
  };

  const refreshPlaybackAndDisplay = async () => {
    // A slow poll must never rewind a newer selection or an edit.
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    const timeout = window.setTimeout(() => request.abort(), 15000);
    try {
      const snapshot = await getSnapshot(request.signal);
      if (snapshot.catalog_revision !== revision.current) {
        const [nextAssets, nextQueue] = await Promise.all([listAssets(request.signal), getQueue(request.signal)]);
        if (current.current !== request) return;
        setAssets(nextAssets);
        setQueue(nextQueue);
        revision.current = snapshot.catalog_revision;
      }
      if (current.current !== request) return;
      const next = applyPlaybackPayload(snapshot.playback, snapshot.display_status);
      setDisplayStatus(snapshot.display_status);
      setDeviceSettings((prev) => JSON.stringify(prev) === JSON.stringify(snapshot.device_settings)
        ? prev : snapshot.device_settings);
      setPlaybackSettings((prev) => JSON.stringify(prev) === JSON.stringify(next.settings) ? prev : next.settings);
      setPlaybackState(next.state);
      setSyncError(false);
    } catch {
      if (current.current === request) setSyncError(true);
    } finally {
      window.clearTimeout(timeout);
      if (current.current === request) {
        current.current = null;
        setLoading(false);
      }
    }
  };

  const load = useEffectEvent(refreshPlaybackAndDisplay);
  useEffect(() => {
    void load();
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, []);

  return {
    assets, queue, setQueue, playbackState, setPlaybackState, playbackSettings,
    setPlaybackSettings, deviceSettings, setDeviceSettings, displayStatus, setDisplayStatus,
    loading, syncError, replaceAssetInState, refreshPlaybackAndDisplay,
  };
}

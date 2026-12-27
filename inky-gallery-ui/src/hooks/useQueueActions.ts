import type { Dispatch, SetStateAction } from 'react';
import {
  addQueueItems,
  applyAssetNow,
  deleteQueueItem,
  reorderQueue,
  sortQueue,
  updateQueueItem,
} from '@/lib/api';
import type { PlaybackSettings, QueueItem, QueueSortMode } from '@/data/types';

interface UseQueueActionsOptions {
  queue: QueueItem[];
  setQueue: Dispatch<SetStateAction<QueueItem[]>>;
  setActiveTab: (tab: 'now-playing' | 'library' | 'queue' | 'settings') => void;
  setPlaybackSettings: Dispatch<SetStateAction<PlaybackSettings>>;
  refreshPlaybackAndDisplay: () => Promise<void>;
  runAction: (message: string, action: () => Promise<void>, options?: { writesDisplay: boolean }) => Promise<boolean>;
}

export function useQueueActions({
  queue,
  setQueue,
  setActiveTab,
  setPlaybackSettings,
  refreshPlaybackAndDisplay,
  runAction,
}: UseQueueActionsOptions) {
  const handleAddToQueue = (assetIds: string[]) =>
    runAction('Updating queue…', async () => {
      await addQueueItems(assetIds);
      await refreshPlaybackAndDisplay();
    });

  const handleApplyAssetNow = (assetId: string) =>
    runAction('Rendering to device…', async () => {
      setActiveTab('now-playing');
      await applyAssetNow(assetId);
      await refreshPlaybackAndDisplay();
    }, { writesDisplay: true });

  const handleUpdateQueueItem = (queueItemId: string, updates: Partial<QueueItem>) =>
    runAction('Saving queue settings…', async () => {
      const updated = await updateQueueItem(queueItemId, updates);
      setQueue((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      await refreshPlaybackAndDisplay();
    });

  const handleRemoveQueueItem = (queueItemId: string) =>
    runAction('Removing queue item…', async () => {
      await deleteQueueItem(queueItemId);
      await refreshPlaybackAndDisplay();
    });

  const handleMoveQueueItem = (queueItemId: string, direction: 'up' | 'down') =>
    runAction('Reordering queue…', async () => {
      const currentIndex = queue.findIndex((item) => item.id === queueItemId);
      if (currentIndex < 0) {
        return;
      }

      const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
      if (targetIndex < 0 || targetIndex >= queue.length) {
        return;
      }

      const orderedIds = queue.map((item) => item.id);
      [orderedIds[currentIndex], orderedIds[targetIndex]] = [
        orderedIds[targetIndex],
        orderedIds[currentIndex],
      ];
      const saved = await reorderQueue(orderedIds);
      setQueue(saved.items);
      setPlaybackSettings(saved.playback_settings);
    });

  const handleSortQueue = (sortMode: QueueSortMode) =>
    runAction('Sorting queue…', async () => {
      const saved = await sortQueue(sortMode);
      setQueue(saved.items);
      setPlaybackSettings(saved.playback_settings);
      await refreshPlaybackAndDisplay();
    });

  return {
    handleAddToQueue,
    handleApplyAssetNow,
    handleUpdateQueueItem,
    handleRemoveQueueItem,
    handleMoveQueueItem,
    handleSortQueue,
  };
}

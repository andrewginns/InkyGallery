import type {
  Asset,
  CropProfile,
  DeviceSettings,
  DevicePatch,
  DisplayStatus,
  PlaybackPayload,
  PlaybackSettings,
  QueueItem,
  QueueSortMode,
  SelectionState,
} from '@/data/types';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function isHtmlResponseText(payload: string) {
  const sample = payload.trim().slice(0, 256).toLowerCase();
  return sample.startsWith('<!doctype html') || sample.startsWith('<html') || sample.includes('<body');
}

async function apiRequest<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, {
    headers: {
      Accept: 'application/json',
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...init?.headers,
    },
    ...init,
  });

  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json')
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    if (response.status === 413) {
      const message =
        typeof payload === 'string'
          ? isHtmlResponseText(payload)
            ? 'Upload too large. Max 20 MiB per file and 64 MiB per request.'
            : payload
          : payload?.error || 'Upload too large. Max 20 MiB per file and 64 MiB per request.';
      throw new ApiError(message, response.status);
    }
    const message =
      typeof payload === 'string'
        ? payload
        : payload?.error || payload?.message || `Request failed with status ${response.status}`;
    throw new ApiError(message, response.status);
  }

  return payload as T;
}

export interface UploadOptions {
  duplicatePolicy?: 'reject' | 'reuse_existing' | 'keep_both';
  autoAddToQueue?: boolean;
}

export interface AppSnapshot {
  catalog_revision: string;
  playback: PlaybackPayload;
  device_settings: DeviceSettings;
  display_status: DisplayStatus;
}

export function getSnapshot(signal: AbortSignal) {
  return apiRequest<AppSnapshot>('/api/snapshot', { signal, cache: 'no-store' });
}

export function fittedImageUrl(item: QueueItem, asset: Asset) {
  const version = [
    item.fit_mode, item.background_mode, item.background_color, asset.crop_profile?.updated_at,
  ].join('-');
  return `/api/queue/items/${item.id}/fitted-image?v=${encodeURIComponent(version)}`;
}

export async function listAssets(signal?: AbortSignal): Promise<Asset[]> {
  const items: Asset[] = [];
  let cursor: number | null = 0;

  while (cursor !== null) {
    const query: string = cursor ? `?cursor=${cursor}` : '';
    const data: { items: Asset[]; next_cursor: number | null } = await apiRequest(`/api/assets${query}`, { signal });
    items.push(...data.items);
    cursor = data.next_cursor;
  }

  return items;
}

export async function uploadAssets(files: File[], options: UploadOptions): Promise<{ created: Asset[] }> {
  const form = new FormData();
  files.forEach((file) => form.append('files[]', file));
  form.append('duplicate_policy', options.duplicatePolicy || 'reject');
  form.append('auto_add_to_queue', String(Boolean(options.autoAddToQueue)));
  return apiRequest('/api/assets', {
    method: 'POST',
    body: form,
  });
}

export function updateAsset(assetId: string, updates: Partial<Pick<Asset, 'favorite' | 'caption'>>) {
  return apiRequest<Asset>(`/api/assets/${assetId}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
}

export function updateAssetCrop(assetId: string, cropProfile: CropProfile) {
  return apiRequest<{ crop_profile: CropProfile; asset: Asset }>(`/api/assets/${assetId}/crop`, {
    method: 'PUT',
    body: JSON.stringify(cropProfile),
  });
}

export function deleteAssetCrop(assetId: string) {
  return apiRequest<{ success: true; deleted: boolean; asset: Asset }>(`/api/assets/${assetId}/crop`, {
    method: 'DELETE',
  });
}

export function deleteAsset(assetId: string) {
  return apiRequest<{ success: true }>(`/api/assets/${assetId}`, {
    method: 'DELETE',
  });
}

export function bulkDeleteAssets(assetIds: string[]) {
  return apiRequest<{ success: true; deleted_asset_ids: string[] }>('/api/assets/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ asset_ids: assetIds }),
  });
}

export async function getQueue(signal?: AbortSignal): Promise<QueueItem[]> {
  const data = await apiRequest<{ items: QueueItem[] }>('/api/queue', { signal });
  return data.items;
}

export async function addQueueItems(assetIds: string[]): Promise<QueueItem[]> {
  const data = await apiRequest<{ items: QueueItem[] }>('/api/queue/items', {
    method: 'POST',
    body: JSON.stringify({ asset_ids: assetIds }),
  });
  return data.items;
}

export function applyAssetNow(assetId: string) {
  return apiRequest<{ queue_item: QueueItem; state: PlaybackPayload['state'] }>('/api/queue/apply-now', {
    method: 'POST',
    body: JSON.stringify({ asset_id: assetId }),
  });
}

export function updateQueueItem(queueItemId: string, updates: Partial<QueueItem>) {
  return apiRequest<QueueItem>(`/api/queue/items/${queueItemId}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
}

export function deleteQueueItem(queueItemId: string) {
  return apiRequest<{ success: true }>(`/api/queue/items/${queueItemId}`, {
    method: 'DELETE',
  });
}

interface SavedOrder {
  items: QueueItem[];
  playback_settings: PlaybackSettings;
}

export function reorderQueue(orderedQueueItemIds: string[]) {
  return apiRequest<SavedOrder>('/api/queue/reorder', {
    method: 'POST',
    body: JSON.stringify({ ordered_queue_item_ids: orderedQueueItemIds }),
  });
}

export function sortQueue(sortMode: QueueSortMode) {
  return apiRequest<SavedOrder>('/api/queue/sort', {
    method: 'POST',
    body: JSON.stringify({ sort_mode: sortMode }),
  });
}

export function getPlayback() {
  return apiRequest<PlaybackPayload>('/api/playback');
}

export function updatePlaybackSettings(updates: Partial<PlaybackSettings>) {
  return apiRequest<PlaybackSettings>('/api/playback', {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
}

export function previewPlayback(payload: {
  asset_id?: string;
  queue_item_id?: string;
  direction?: 'next' | 'previous';
}) {
  return apiRequest('/api/playback/preview', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export interface Selection {
  asset_id: string;
  queue_item_id: string | null;
}

export function selectionFor(state: SelectionState, target: 'active' | 'preview' | 'selected' = 'selected'): Selection {
  const preview = target === 'preview' || (target === 'selected' && state.preview_asset_id);
  const asset_id = preview ? state.preview_asset_id : state.active_asset_id;
  const queue_item_id = preview ? state.preview_queue_item_id : state.active_queue_item_id;
  if (!asset_id) throw new Error('Choose a photo in Now Playing first.');
  return { asset_id, queue_item_id };
}

export function cancelPreview(state: SelectionState) {
  return apiRequest('/api/playback/preview', {
    method: 'DELETE', body: JSON.stringify({ expected: selectionFor(state, 'preview') }),
  });
}

export function applyPreview(state: SelectionState) {
  return apiRequest('/api/playback/apply', {
    method: 'POST', body: JSON.stringify({ expected: selectionFor(state, 'preview') }),
  });
}

export function rerenderActivePlayback(state: SelectionState, force = false) {
  return apiRequest('/api/playback/rerender-active', {
    method: 'POST', body: JSON.stringify({ force, expected: selectionFor(state, 'active') }),
  });
}

export async function simulatePanel(settings: DeviceSettings, expected: Selection, signal: AbortSignal): Promise<Blob> {
  const { image_settings, inverted_image } = settings;
  const response = await fetch('/api/display/preview', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'image/png' },
    body: JSON.stringify({ image_settings, inverted_image, expected }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || 'The display preview could not be prepared.');
  }
  return response.blob();
}

export function pausePlayback() {
  return apiRequest('/api/playback/pause', { method: 'POST' });
}

export function resumePlayback() {
  return apiRequest('/api/playback/resume', { method: 'POST' });
}

export function nextPlayback() {
  return apiRequest('/api/playback/next', { method: 'POST' });
}

export function previousPlayback() {
  return apiRequest('/api/playback/previous', { method: 'POST' });
}

export function getDeviceSettings() {
  return apiRequest<DeviceSettings>('/api/device/settings');
}

export function updateDeviceSettings(updates: Partial<DeviceSettings>) {
  return apiRequest<DeviceSettings>('/api/device/settings', {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });
}

export function updateAppSettings(deviceSettings: DevicePatch, playbackSettings: Partial<PlaybackSettings>) {
  return apiRequest<{
    device_settings: DeviceSettings;
    playback_settings: PlaybackSettings;
    display_status: DisplayStatus;
  }>('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify({
      device_settings: deviceSettings,
      playback_settings: playbackSettings,
    }),
  });
}

export function getDisplayStatus() {
  return apiRequest<DisplayStatus>('/api/display/status');
}

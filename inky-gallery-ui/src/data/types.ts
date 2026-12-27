export interface CropProfile {
  x: number;
  y: number;
  width: number;
  height: number;
  updated_at?: string;
}

export interface Asset {
  id: string;
  filename_original: string;
  width: number;
  height: number;
  file_size_bytes: number;
  mime_type: string;
  favorite: boolean;
  caption: string | null;
  created_at: string;
  updated_at?: string;
  thumbnail_url: string | null;
  thumbnail_url_md?: string | null;
  original_url: string;
  crop_profile: CropProfile | null;
}

export interface QueueItem {
  id: string;
  asset_id: string;
  position: number;
  enabled: boolean;
  timeout_seconds_override: number | null;
  fit_mode: 'cover' | 'contain';
  background_mode: 'blur' | 'solid' | 'none';
  background_color: string | null;
  asset: Pick<Asset, 'id' | 'filename_original' | 'thumbnail_url' | 'original_url'>;
}

export type QueueSortMode =
  | 'manual'
  | 'name_asc'
  | 'name_desc'
  | 'uploaded_newest'
  | 'uploaded_oldest';

export interface PlaybackSettings {
  default_timeout_seconds: number;
  loop_enabled: boolean;
  shuffle_enabled: boolean;
  auto_advance_enabled: boolean;
  queue_sort_mode: QueueSortMode;
}

export interface PlaybackState {
  mode: 'idle' | 'preview' | 'displaying' | 'paused';
  active_queue_item_id: string | null;
  active_asset_id: string | null;
  preview_queue_item_id: string | null;
  preview_asset_id: string | null;
  display_started_at: string | null;
  display_expires_at: string | null;
  current_image_url: string | null;
  last_rendered_url: string | null;
  last_image_hash?: string | null;
  last_rendered_at?: string | null;
  time_remaining_seconds?: number | null;
  observed_at_ms?: number;
}

export type DitherMode = 'photo' | 'classic' | 'graphics' | 'fine' | 'atkinson';

export interface DeviceSettings {
  name: string;
  resolution: [number, number];
  orientation: 'horizontal' | 'vertical';
  inverted_image: boolean;
  timezone: string;
  time_format: '12h' | '24h';
  log_system_stats: boolean;
  image_settings: {
    dither_mode: DitherMode;
    saturation: number;
    contrast: number;
    sharpness: number;
    brightness: number;
    inky_saturation: number;
  };
}

export type DevicePatch = Partial<Omit<DeviceSettings, 'image_settings'>> & {
  image_settings?: Partial<DeviceSettings['image_settings']>;
};

export type SelectionState = Pick<PlaybackState,
  'active_asset_id' | 'active_queue_item_id' | 'preview_asset_id' | 'preview_queue_item_id'>;

export interface DisplayStatus extends SelectionState {
  resolution: [number, number];
  orientation: 'horizontal' | 'vertical';
  mode: PlaybackState['mode'];
  current_image_url: string;
  current_image_hash: string | null;
  last_rendered_at: string | null;
  default_timeout_seconds: number;
  time_remaining_seconds: number | null;
  buttons?: { state: 'ready' | 'disabled' | 'unavailable' | 'starting' | 'stopped'; actions: Record<string, string> };
  navigation?: { pending: number; recent: {id: number; status: string; action: string}[] };
  preload?: { state: string; ms?: number };
  hardware: {
    display_type: 'inky';
    hardware_enabled: boolean;
    hardware_ready: boolean;
    detected_model: string | null;
    detected_resolution: [number, number] | null;
    init_error: string | null;
    current_image_path: string;
    current_image_exists: boolean;
    dither_modes?: DitherMode[];
    driver_version?: string | null;
    app_revision?: string | null;
    pi_model?: string | null;
    eeprom_variant?: number | null;
    refresh_speed?: string | null;
    refreshing?: boolean;
    last_refresh_ms?: number | null;
    skipped?: number;
    palette?: string | null;
  };
}

export interface PlaybackPayload {
  settings: PlaybackSettings;
  state: PlaybackState;
  active_item: QueueItem | null;
  preview_item: QueueItem | null;
}

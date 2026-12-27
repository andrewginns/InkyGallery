import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Monitor,
  RotateCcw,
  RotateCw,
  Sun,
  Contrast,
  Sparkles,
  Palette,
  Droplets,
  Save,
  Clock,
  Globe,
  Activity,
  FlipVertical,
  Info,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import InkPreview from '@/components/InkPreview';
import type { DeviceSettings, DisplayStatus, DitherMode, PlaybackSettings } from '@/data/types';
import type { ResolvedTheme, ThemePreference } from '@/lib/theme';

const modes: Record<DitherMode, { label: string; help: string }> = {
  photo: { label: 'Photo · Paper white', help: 'Preserves light skin tones and pale skies. Start at brightness 1.00.' },
  fine: { label: 'Fine photo · Burkes + DBS', help: 'Refines the ink pattern for viewing at a distance. The first render takes several seconds.' },
  atkinson: { label: 'Atkinson', help: 'More contrast at edges. Some highlights and shadows may lose detail.' },
  graphics: { label: 'Graphics · Neutral text', help: 'Uses pure ink colours to keep grey type and lines free of coloured speckles.' },
  classic: { label: 'Classic · Floyd–Steinberg', help: 'Original Gallery rendering. For a darker photo, try brightness 0.85.' },
};

interface SettingsProps {
  displayStatus: DisplayStatus | null;
  onRefresh: () => void;
  deviceSettings: DeviceSettings;
  playbackSettings: PlaybackSettings;
  onSave: (deviceSettings: DeviceSettings, playbackSettings: PlaybackSettings, onSaved: () => void) => void;
  themePreference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  onThemePreferenceChange: (themePreference: ThemePreference) => void;
  saving?: boolean;
}

export default function Settings({
  displayStatus,
  onRefresh,
  deviceSettings,
  playbackSettings,
  onSave,
  themePreference,
  resolvedTheme,
  onThemePreferenceChange,
  saving = false,
}: SettingsProps) {
  const [draftDevice, setDevice] = useState<DeviceSettings | null>(null);
  const [draftPlayback, setPlayback] = useState<PlaybackSettings | null>(null);
  const localDevice = draftDevice ?? deviceSettings;
  const localPlayback = draftPlayback ?? playbackSettings;
  const hasChanges = Boolean(draftDevice || draftPlayback);
  const hardware = displayStatus?.hardware;
  const mode = localDevice.image_settings.dither_mode ?? 'classic';
  const hasSelection = Boolean(displayStatus?.active_asset_id || displayStatus?.preview_asset_id);

  const updateDevice = (patch: Partial<DeviceSettings>) => {
    setDevice((prev) => ({ ...(prev ?? deviceSettings), ...patch }));
  };

  const updateImageSetting = <K extends keyof DeviceSettings['image_settings']>(
    key: K, value: DeviceSettings['image_settings'][K]
  ) => {
    setDevice((prev) => {
      const base = prev ?? deviceSettings;
      return { ...base, image_settings: { ...base.image_settings, [key]: value } };
    });
  };

  const updatePlayback = (patch: Partial<PlaybackSettings>) =>
    setPlayback((prev) => ({ ...(prev ?? playbackSettings), ...patch }));

  const handleReset = () => {
    setDevice(null);
    setPlayback(null);
  };

  const handleSave = () => onSave(localDevice, localPlayback, handleReset);

  const defaults = {
    brightness: 1.0,
    contrast: 1.0,
    sharpness: 1.0,
    saturation: 1.0,
    inky_saturation: 0.5,
  };

  const isDefault = (key: string) => {
    return localDevice.image_settings[key as keyof typeof localDevice.image_settings] ===
      defaults[key as keyof typeof defaults];
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-auto px-4 pt-3 pb-40">
        {/* Playback Settings */}
        <section className="mb-6">
          <div className="flex items-center gap-2 mb-3">
            <Monitor className="w-4 h-4 text-primary" />
            <h3 className="text-sm font-semibold">Playback</h3>
          </div>

          <div className="space-y-4 bg-card rounded-xl p-4">
            {/* Default timeout */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-sm flex items-center gap-2">
                  <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                  Default timeout
                </Label>
                <span className="text-sm text-mono font-medium">
                  {Math.floor(localPlayback.default_timeout_seconds / 60)}m
                </span>
              </div>
              <Slider
                value={[localPlayback.default_timeout_seconds]}
                min={10}
                max={3600}
                step={10}
                onValueChange={([v]: number[]) => updatePlayback({ default_timeout_seconds: v })}
              />
              <div className="flex justify-between text-[10px] text-muted-foreground">
                <span>10s</span>
                <span>60m</span>
              </div>
            </div>

            <Separator />

            {/* Loop */}
            <div className="flex items-center justify-between">
              <Label className="text-sm flex items-center gap-2 cursor-pointer">
                <RotateCw className="w-3.5 h-3.5 text-muted-foreground" />
                Loop playback
              </Label>
              <Switch
                checked={localPlayback.loop_enabled}
                onCheckedChange={(v: boolean) => updatePlayback({ loop_enabled: v })}
                id="toggle-loop"
              />
            </div>

            {/* Shuffle */}
            <div className="flex items-center justify-between">
              <Label className="text-sm flex items-center gap-2 cursor-pointer">
                <Activity className="w-3.5 h-3.5 text-muted-foreground" />
                Shuffle
              </Label>
              <Switch
                checked={localPlayback.shuffle_enabled}
                onCheckedChange={(v: boolean) => updatePlayback({ shuffle_enabled: v })}
                id="toggle-shuffle"
              />
            </div>

            {/* Auto-advance */}
            <div className="flex items-center justify-between">
              <div>
                <Label className="text-sm flex items-center gap-2 cursor-pointer">
                  <RotateCcw className="w-3.5 h-3.5 text-muted-foreground" />
                  Auto-advance
                </Label>
                <p className="text-xs text-muted-foreground ml-5.5 mt-0.5">
                  Automatically show next image when timeout expires
                </p>
              </div>
              <Switch
                checked={localPlayback.auto_advance_enabled}
                onCheckedChange={(v: boolean) => updatePlayback({ auto_advance_enabled: v })}
                id="toggle-auto-advance"
              />
            </div>
          </div>
        </section>

        {/* Appearance */}
        <section className="mb-6">
          <div className="flex items-center gap-2 mb-3">
            <Palette className="w-4 h-4 text-primary" />
            <h3 className="text-sm font-semibold">Appearance</h3>
          </div>

          <div className="space-y-4 bg-card rounded-xl p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label className="text-sm flex items-center gap-2">
                  <Palette className="w-3.5 h-3.5 text-muted-foreground" />
                  Theme
                </Label>
                <p className="text-xs text-muted-foreground ml-5.5 mt-0.5">
                  Applies to this browser immediately
                </p>
              </div>
              <Select
                value={themePreference}
                onValueChange={(value: string) =>
                  onThemePreferenceChange(value as ThemePreference)
                }
              >
                <SelectTrigger className="h-8 w-28 text-sm rounded-lg" id="select-theme">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="system">System</SelectItem>
                  <SelectItem value="light">Light</SelectItem>
                  <SelectItem value="dark">Dark</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-xs text-muted-foreground">Currently using</span>
              <Badge variant="secondary" className="text-xs">
                {resolvedTheme === 'dark' ? 'Dark mode' : 'Light mode'}
              </Badge>
            </div>
          </div>
        </section>

        {/* Display Settings */}
        <section className="mb-6">
          <div className="flex items-center gap-2 mb-3">
            <Monitor className="w-4 h-4 text-primary" />
            <h3 className="text-sm font-semibold">Display</h3>
          </div>

          <div className="space-y-4 bg-card rounded-xl p-4">
            {/* Resolution info */}
            <div className="flex items-center justify-between">
              <Label className="text-sm flex items-center gap-2">
                <Monitor className="w-3.5 h-3.5 text-muted-foreground" />
                Resolution
              </Label>
              <Badge variant="secondary" className="text-xs text-mono">
                {localDevice.resolution[0]} × {localDevice.resolution[1]}
              </Badge>
            </div>

            {hardware?.driver_version && (
              <div className="rounded-lg bg-muted/60 px-3 py-2.5 space-y-1 text-xs text-muted-foreground">
                <div className="flex justify-between items-center gap-2">
                  <span className="font-medium text-foreground">
                    {hardware.dither_modes?.length ? 'Spectra 6 · 7.3″' : 'Inky display'}
                  </span>
                  <span>Inky {hardware.driver_version}</span>
                </div>
                {hardware.pi_model && <div>{hardware.pi_model}</div>}
                {hardware.app_revision && <div>Gallery {hardware.app_revision.slice(0, 7)}</div>}
                {hardware.refresh_speed && (
                  <div>
                    {hardware.refreshing ? 'Refreshing…' : hardware.refresh_speed.toLowerCase() + ' refresh'}
                    {hardware.last_refresh_ms != null && ' · last ' + (hardware.last_refresh_ms / 1000).toFixed(1) + ' s'}
                    {Boolean(hardware.skipped) && ' · ' + hardware.skipped + ' skipped'}
                  </div>
                )}
              </div>
            )}

            {/* Orientation */}
            <div className="flex items-center justify-between">
              <Label className="text-sm flex items-center gap-2">
                <Monitor className="w-3.5 h-3.5 text-muted-foreground" />
                Orientation
              </Label>
              <Badge variant="secondary" className="text-xs">
                Portrait only
              </Badge>
            </div>

            {/* Invert */}
            <div className="flex items-center justify-between">
              <Label className="text-sm flex items-center gap-2 cursor-pointer">
                <FlipVertical className="w-3.5 h-3.5 text-muted-foreground" />
                Invert image
              </Label>
              <Switch
                checked={localDevice.inverted_image}
                onCheckedChange={(v: boolean) => updateDevice({ inverted_image: v })}
                id="toggle-invert"
              />
            </div>

            <Separator />

            {/* Timezone */}
            <div className="flex items-center justify-between">
              <Label className="text-sm flex items-center gap-2">
                <Globe className="w-3.5 h-3.5 text-muted-foreground" />
                Timezone
              </Label>
              <Select
                value={localDevice.timezone}
                onValueChange={(v: string) => updateDevice({ timezone: v })}
              >
                <SelectTrigger className="h-8 w-48 text-sm rounded-lg" id="select-timezone">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="America/New_York">America/New_York</SelectItem>
                  <SelectItem value="America/Chicago">America/Chicago</SelectItem>
                  <SelectItem value="America/Denver">America/Denver</SelectItem>
                  <SelectItem value="America/Los_Angeles">America/Los_Angeles</SelectItem>
                  <SelectItem value="UTC">UTC</SelectItem>
                  <SelectItem value="Europe/London">Europe/London</SelectItem>
                  <SelectItem value="Europe/Berlin">Europe/Berlin</SelectItem>
                  <SelectItem value="Asia/Tokyo">Asia/Tokyo</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Time format */}
            <div className="flex items-center justify-between">
              <Label className="text-sm flex items-center gap-2">
                <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                Time format
              </Label>
              <Select
                value={localDevice.time_format}
                onValueChange={(v: string) => updateDevice({ time_format: v as '12h' | '24h' })}
              >
                <SelectTrigger className="h-8 w-24 text-sm rounded-lg" id="select-time-format">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="12h">12-hour</SelectItem>
                  <SelectItem value="24h">24-hour</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Log stats */}
            <div className="flex items-center justify-between">
              <Label className="text-sm flex items-center gap-2 cursor-pointer">
                <Activity className="w-3.5 h-3.5 text-muted-foreground" />
                Log system stats
              </Label>
              <Switch
                checked={localDevice.log_system_stats}
                onCheckedChange={(v: boolean) => updateDevice({ log_system_stats: v })}
                id="toggle-log-stats"
              />
            </div>
          </div>
        </section>

        {/* Image Enhancement */}
        <section className="mb-6">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-primary" />
              <h3 className="text-sm font-semibold">Image Enhancement</h3>
            </div>
            <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
              <Info className="w-3 h-3" />
              Global — applies to all images
            </div>
          </div>

          <div className="space-y-5 bg-card rounded-xl p-4">
            {Boolean(hardware?.dither_modes?.length) && (
              <div className="space-y-2.5">
                <Label htmlFor="select-dithering" className="text-sm">Dithering</Label>
                <Select value={mode} onValueChange={(v: DitherMode) => updateImageSetting('dither_mode', v)}>
                  <SelectTrigger className="w-full rounded-lg text-sm" id="select-dithering">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(['photo', 'fine', 'atkinson', 'graphics', 'classic'] as const)
                      .filter((key) => hardware?.dither_modes?.includes(key))
                      .map((key) => <SelectItem key={key} value={key}>{modes[key].label}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-xs leading-relaxed text-muted-foreground">{modes[mode]?.help}</p>
                <InkPreview settings={localDevice} disabled={!hasSelection || saving} />
                {!hasSelection && <p className="text-xs text-muted-foreground">Select a photo first to preview it.</p>}
                <Separator />
              </div>
            )}
            {/* Brightness */}
            <EnhancementSlider
              icon={<Sun className="w-3.5 h-3.5" />}
              label="Brightness"
              value={localDevice.image_settings.brightness}
              defaultValue={defaults.brightness}
              min={0}
              max={2}
              step={0.05}
              onChange={(v) => updateImageSetting('brightness', v)}
              isDefault={isDefault('brightness')}
            />

            {/* Contrast */}
            <EnhancementSlider
              icon={<Contrast className="w-3.5 h-3.5" />}
              label="Contrast"
              value={localDevice.image_settings.contrast}
              defaultValue={defaults.contrast}
              min={0}
              max={2}
              step={0.05}
              onChange={(v) => updateImageSetting('contrast', v)}
              isDefault={isDefault('contrast')}
            />

            {/* Sharpness */}
            <EnhancementSlider
              icon={<Sparkles className="w-3.5 h-3.5" />}
              label="Sharpness"
              value={localDevice.image_settings.sharpness}
              defaultValue={defaults.sharpness}
              min={0}
              max={2}
              step={0.05}
              onChange={(v) => updateImageSetting('sharpness', v)}
              isDefault={isDefault('sharpness')}
            />

            {/* Saturation */}
            <EnhancementSlider
              icon={<Palette className="w-3.5 h-3.5" />}
              label="Saturation"
              value={localDevice.image_settings.saturation}
              defaultValue={defaults.saturation}
              min={0}
              max={2}
              step={0.05}
              onChange={(v) => updateImageSetting('saturation', v)}
              isDefault={isDefault('saturation')}
            />

            <Separator />

            {/* Inky Saturation */}
            {(!hardware?.dither_modes?.length || mode === 'photo' || mode === 'classic') && <EnhancementSlider
              icon={<Droplets className="w-3.5 h-3.5" />}
              label="Inky Saturation"
              value={localDevice.image_settings.inky_saturation}
              defaultValue={defaults.inky_saturation}
              min={0}
              max={1}
              step={0.05}
              onChange={(v) => updateImageSetting('inky_saturation', v)}
              isDefault={isDefault('inky_saturation')}
              hint="E-ink display color intensity"
            />}
            {Boolean(hardware?.dither_modes?.length) && (
              <div className="space-y-2">
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Saved changes take effect on the next refresh. Redraw the current photo to see them immediately.
                </p>
                <Button variant="secondary" className="w-full rounded-lg gap-2" id="btn-redraw"
                  disabled={saving || hasChanges || !displayStatus?.active_asset_id || hardware?.refreshing}
                  onClick={onRefresh}>
                  <RotateCw className="size-4" /> Redraw current photo
                </Button>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Sticky save bar */}
      {hasChanges && (
        <div className="fixed bottom-16 left-0 right-0 px-4 py-3 bg-background/90 backdrop-blur-lg border-t border-border animate-slide-up">
          <div className="flex gap-2 max-w-lg mx-auto">
            <Button
              variant="outline"
              className="flex-1 h-10 rounded-xl gap-1.5"
              onClick={handleReset}
              disabled={saving}
            >
              <RotateCcw className="w-4 h-4" />
              Reset
            </Button>
            <Button
              className="flex-1 h-10 rounded-xl gap-1.5"
              onClick={handleSave}
              id="btn-save-settings"
              disabled={saving}
            >
              <Save className="w-4 h-4" />
              {saving ? 'Saving…' : 'Save Changes'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// Enhancement slider component
function EnhancementSlider({
  icon,
  label,
  value,
  defaultValue,
  min,
  max,
  step,
  onChange,
  isDefault,
  hint,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  isDefault: boolean;
  hint?: string;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <Label className="text-sm flex items-center gap-2">
          <span className="text-muted-foreground">{icon}</span>
          {label}
        </Label>
        <div className="flex items-center gap-2">
          <span className="text-sm text-mono font-medium w-10 text-right">
            {value.toFixed(2)}
          </span>
          {!isDefault && (
            <button
              onClick={() => onChange(defaultValue)}
              className="text-[10px] text-primary hover:text-primary/80 underline"
            >
              Reset
            </button>
          )}
        </div>
      </div>
      {hint && (
        <p className="text-[11px] text-muted-foreground ml-5.5">{hint}</p>
      )}
      <Slider
        value={[value]}
        min={min}
        max={max}
        step={step}
        onValueChange={([v]: number[]) => onChange(v)}
      />
    </div>
  );
}

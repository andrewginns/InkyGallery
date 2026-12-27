import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  MoreVertical,
  Eye,
  Trash2,
  Settings2,
  ArrowUpDown,
  Maximize,
  Minimize,
  Palette,
  MonitorPlay,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import type { QueueItem, PlaybackState, QueueSortMode } from '@/data/types';

interface QueueProps {
  busy: boolean;
  errorMessage: string | null;
  queue: QueueItem[];
  playbackState: PlaybackState;
  defaultTimeout: number;
  sortMode: QueueSortMode;
  onPreview: (queueItemId: string) => void;
  onUpdateItem: (queueItemId: string, updates: Partial<QueueItem>) => Promise<boolean>;
  onRemoveItem: (queueItemId: string) => void;
  onMoveItem: (queueItemId: string, direction: 'up' | 'down') => void;
  onSortChange: (sortMode: QueueSortMode) => void;
}

function formatTimeout(seconds: number | null, defaultSeconds: number): string {
  const s = seconds ?? defaultSeconds;
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  if (s % 60 === 0) return `${mins}m`;
  return `${mins}m ${s % 60}s`;
}

export default function Queue({
  busy,
  errorMessage,
  queue,
  playbackState,
  defaultTimeout,
  sortMode,
  onPreview,
  onUpdateItem,
  onRemoveItem,
  onMoveItem,
  onSortChange,
}: QueueProps) {
  const [editingItem, setEditingItem] = useState<QueueItem | null>(null);

  const handleSaveItemSettings = async (updated: QueueItem) => {
    const saved = await onUpdateItem(updated.id, {
      fit_mode: updated.fit_mode,
      background_mode: updated.background_mode,
      background_color: updated.background_color,
      timeout_seconds_override: updated.timeout_seconds_override,
    });
    if (saved) setEditingItem(null);
  };

  const enabledCount = queue.filter((q) => q.enabled).length;
  const activeIndex = queue.findIndex((item) => item.id === playbackState.active_queue_item_id);
  function goToActive() {
    const row = document.getElementById(`queue-item-${playbackState.active_queue_item_id}`);
    row?.scrollIntoView({ block: 'center', behavior: 'instant' });
    row?.querySelector('button')?.focus({ preventScroll: true });
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pb-3 pt-3">
        <div className="min-w-0 text-xs text-muted-foreground">
          <span>{enabledCount} of {queue.length} enabled</span>
          {activeIndex >= 0 && (
            <button className="flex min-h-7 items-center gap-1 font-medium text-primary" onClick={goToActive}>
              <MonitorPlay className="size-3.5" /> Go to live · {activeIndex + 1}
            </button>
          )}
        </div>
        <Select disabled={busy} value={sortMode} onValueChange={(value) => onSortChange(value as QueueSortMode)}>
          <SelectTrigger aria-label="Sort queue" className="h-10 w-auto gap-1.5 rounded-xl bg-card text-xs" id="queue-sort">
            <ArrowUpDown className="size-3.5" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="manual">Manual order</SelectItem>
            <SelectItem value="name_asc">Name A–Z</SelectItem>
            <SelectItem value="name_desc">Name Z–A</SelectItem>
            <SelectItem value="uploaded_newest">Newest first</SelectItem>
            <SelectItem value="uploaded_oldest">Oldest first</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5 pt-1">
        {queue.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-sm">
            <MonitorPlay className="size-9 text-primary" />
            <p className="font-semibold">Your queue is empty</p>
            <p className="text-muted-foreground">Choose photos in the Library to start a slideshow.</p>
          </div>
        ) : (
          <ol className="space-y-2" aria-label="Playback order">
            {queue.map((item, index) => {
              const active = item.id === playbackState.active_queue_item_id;
              const preview = item.id === playbackState.preview_queue_item_id;
              const filename = item.asset.filename_original;
              const identity = `${index + 1}, ${filename}`;
              return (
                <li
                  key={item.id}
                  id={`queue-item-${item.id}`}
                  className={`flex items-center gap-1 rounded-2xl border p-2 shadow-sm ${
                    active ? 'border-emerald-600/50 bg-emerald-500/5' :
                    preview ? 'border-primary/50 bg-accent/60' : 'border-border/40 bg-card'
                  }`}
                >
                  <button
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left"
                    onClick={() => onPreview(item.id)}
                    disabled={busy}
                    id={`queue-item-${item.id}-preview`}
                  >
                    <span className="sr-only">Preview</span>
                    <span className="relative shrink-0">
                      <img src={item.asset.thumbnail_url || item.asset.original_url} alt="" loading="lazy"
                        className={`h-16 w-12 rounded-lg object-cover ${item.enabled ? '' : 'opacity-50 grayscale'}`} />
                      <span className="absolute bottom-1 left-1 min-w-5 rounded-md bg-black/75 px-1 text-center text-[11px] font-semibold leading-5 text-white">
                        {index + 1}
                      </span>
                    </span>
                    <span className="min-w-0 space-y-1">
                      <span className="block truncate text-sm font-semibold">{filename}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {item.fit_mode === 'cover' ? 'Cover' : 'Contain'} · {formatTimeout(item.timeout_seconds_override, defaultTimeout)}
                      </span>
                      {(active || preview || !item.enabled) && (
                        <span className="flex flex-wrap gap-1 text-[11px] font-semibold">
                          {active && <span className="text-emerald-800 dark:text-emerald-300">On display</span>}
                          {preview && <span className="text-primary">Preview</span>}
                          {!item.enabled && <span className="text-muted-foreground">Disabled</span>}
                        </span>
                      )}
                    </span>
                  </button>
                  <Switch
                    checked={item.enabled}
                    onCheckedChange={(enabled: boolean) => onUpdateItem(item.id, { enabled })}
                    aria-label={`Include ${identity} in playback`}
                    disabled={busy}
                    id={`toggle-${item.id}`}
                  />
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="size-10 shrink-0 rounded-xl"
                        aria-label={`Actions for ${identity}`} disabled={busy}>
                        <MoreVertical className="size-5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" collisionPadding={12} className="w-52 rounded-xl p-1.5">
                      <DropdownMenuItem className="min-h-10 rounded-lg" onSelect={() => onPreview(item.id)}>
                        <Eye /> Preview photo
                      </DropdownMenuItem>
                      <DropdownMenuItem className="min-h-10 rounded-lg" onSelect={() => setEditingItem(item)}
                        id={`queue-item-${item.id}-settings`}>
                        <Settings2 /> Item settings
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem disabled={index === 0} className="min-h-10 rounded-lg" onSelect={() => onMoveItem(item.id, 'up')}>
                        <ChevronUp /> Move up
                      </DropdownMenuItem>
                      <DropdownMenuItem disabled={index === queue.length - 1} className="min-h-10 rounded-lg" onSelect={() => onMoveItem(item.id, 'down')}>
                        <ChevronDown /> Move down
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="min-h-10 rounded-lg text-destructive focus:text-destructive"
                        onSelect={() => onRemoveItem(item.id)} id={`queue-item-${item.id}-remove`}>
                        <Trash2 /> Remove from queue
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      <Sheet open={!!editingItem} onOpenChange={(open) => { if (!open && !busy) setEditingItem(null); }}>
        <SheetContent side="bottom" className="mx-auto max-h-[92dvh] max-w-lg overflow-y-auto rounded-t-2xl">
          {editingItem && (
            <ItemSettingsEditor
              item={editingItem}
              defaultTimeout={defaultTimeout}
              onSave={handleSaveItemSettings}
              onCancel={() => setEditingItem(null)}
              busy={busy}
              errorMessage={errorMessage}
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

// Extracted item settings editor
function ItemSettingsEditor({
  item,
  defaultTimeout,
  onSave,
  onCancel,
  busy,
  errorMessage,
}: {
  busy: boolean;
  errorMessage: string | null;
  item: QueueItem;
  defaultTimeout: number;
  onSave: (item: QueueItem) => void;
  onCancel: () => void;
}) {
  const [fitMode, setFitMode] = useState(item.fit_mode);
  const [bgMode, setBgMode] = useState(item.background_mode);
  const [bgColor, setBgColor] = useState(item.background_color || '#000000');
  const [timeoutOverride, setTimeoutOverride] = useState<number | null>(
    item.timeout_seconds_override
  );
  const [useCustomTimeout, setUseCustomTimeout] = useState(
    item.timeout_seconds_override !== null
  );

  const handleSave = () => {
    onSave({
      ...item,
      fit_mode: fitMode,
      background_mode: bgMode,
      background_color: bgMode === 'solid' ? bgColor : null,
      timeout_seconds_override: useCustomTimeout ? (timeoutOverride ?? defaultTimeout) : null,
    });
  };

  return (
    <div className="space-y-5 pb-6">
      <SheetHeader>
        <SheetTitle className="flex items-center gap-3 pr-6">
          <img
            src={item.asset.thumbnail_url || item.asset.original_url}
            alt={item.asset.filename_original}
            className="w-10 h-10 rounded-lg object-cover"
          />
          <div className="min-w-0">
            <p className="text-sm font-semibold truncate">{item.asset.filename_original}</p>
            <p className="text-xs text-muted-foreground font-normal">Queue item settings</p>
          </div>
        </SheetTitle>
      </SheetHeader>

      {/* Fit Mode */}
      <div className="space-y-2">
        <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
          Fit Mode
        </Label>
        <div className="grid grid-cols-2 gap-2">
          <button
            aria-pressed={fitMode === 'cover'} onClick={() => setFitMode('cover')}
            className={`flex items-center gap-2 p-3 rounded-xl border text-left text-sm transition-colors ${
              fitMode === 'cover'
                ? 'border-primary bg-primary/5 text-primary'
                : 'border-border hover:border-border/80'
            }`}
          >
            <Maximize className="w-4 h-4 flex-shrink-0" />
            <div>
              <p className="font-medium">Cover</p>
              <p className="text-[11px] text-muted-foreground">Fill the display</p>
            </div>
          </button>
          <button
            aria-pressed={fitMode === 'contain'} onClick={() => setFitMode('contain')}
            className={`flex items-center gap-2 p-3 rounded-xl border text-left text-sm transition-colors ${
              fitMode === 'contain'
                ? 'border-primary bg-primary/5 text-primary'
                : 'border-border hover:border-border/80'
            }`}
          >
            <Minimize className="w-4 h-4 flex-shrink-0" />
            <div>
              <p className="font-medium">Contain</p>
              <p className="text-[11px] text-muted-foreground">Show full image</p>
            </div>
          </button>
        </div>
      </div>

      {/* Background Mode (only when contain) */}
      {fitMode === 'contain' && (
        <div className="space-y-2 animate-fade-in">
          <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
            Background
          </Label>
          <div className="grid grid-cols-3 gap-2">
            {(['blur', 'solid', 'none'] as const).map((mode) => (
              <button
                key={mode} aria-pressed={bgMode === mode}
                onClick={() => setBgMode(mode)}
                className={`p-2.5 rounded-xl border text-center text-sm font-medium capitalize transition-colors ${
                  bgMode === mode
                    ? 'border-primary bg-primary/5 text-primary'
                    : 'border-border hover:border-border/80'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          {/* Color picker for solid */}
          {bgMode === 'solid' && (
            <div className="flex items-center gap-3 animate-fade-in">
              <Palette className="w-4 h-4 text-muted-foreground" />
              <input
                type="color" aria-label="Choose background colour"
                value={/^#[0-9a-f]{6}$/i.test(bgColor) ? bgColor : '#ffffff'}
                onChange={(e) => setBgColor(e.target.value)}
                className="w-10 h-10 rounded-lg border border-border cursor-pointer"
              />
              <Input aria-label="Background colour code"
                value={bgColor}
                onChange={(e) => setBgColor(e.target.value)}
                className="h-10 text-sm font-mono w-28 rounded-lg"
              />
            </div>
          )}
        </div>
      )}

      <Separator />

      {/* Timeout */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <Label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
            Display Timeout
          </Label>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">Custom</span>
            <Switch
              checked={useCustomTimeout}
              onCheckedChange={(checked: boolean) => {
                setUseCustomTimeout(checked);
                if (checked && timeoutOverride === null) {
                  setTimeoutOverride(defaultTimeout);
                }
              }}
              aria-label="Use custom display time"
            />
          </div>
        </div>

        {useCustomTimeout ? (
          <div className="space-y-2 animate-fade-in">
            <Slider aria-label="Display time in seconds" aria-valuetext={formatTimeout(timeoutOverride, defaultTimeout)}
              value={[timeoutOverride ?? defaultTimeout]}
              min={10}
              max={3600}
              step={10}
              onValueChange={([v]: number[]) => setTimeoutOverride(v)}
            />
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>10s</span>
              <span className="text-mono font-medium text-foreground">
                {formatTimeout(timeoutOverride, defaultTimeout)}
              </span>
              <span>60m</span>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Using default: {formatTimeout(null, defaultTimeout)}
          </p>
        )}
      </div>

      {errorMessage && <p role="alert" className="text-sm text-destructive">{errorMessage}</p>}
      <div className="flex gap-2 pt-2">
        <Button variant="outline" className="flex-1 h-10 rounded-xl" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button className="flex-1 h-10 rounded-xl" disabled={busy} onClick={handleSave}>
          Save Changes
        </Button>
      </div>
    </div>
  );
}

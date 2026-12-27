import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { fittedImageUrl } from '@/lib/api';
import { Clock, Crop, Eye, FileText, Pause, Play, Repeat, Send, Shuffle, SkipBack, SkipForward, ImageIcon, LoaderCircle, Maximize2 } from 'lucide-react';
import type { Asset, DeviceSettings, DitherMode, PlaybackSettings, PlaybackState, QueueItem } from '@/data/types';
import CropEditorDialog from '@/components/CropEditorDialog';
import InkPreview from '@/components/InkPreview';
import {
  cropProfileToImageStyle,
  getEffectiveCropProfile,
  getPreviewAspectRatio,
} from '@/lib/crop';
import { derivePlaybackView } from '@/lib/playback-view';

interface NowPlayingProps {
  availableModes?: DitherMode[];
  playbackState: PlaybackState;
  playbackSettings: PlaybackSettings;
  deviceSettings: DeviceSettings;
  queue: QueueItem[];
  assets: Asset[];
  isRendering?: boolean;
  busy: boolean;
  onStart: () => void;
  onPrevious: () => void;
  onPause: () => void;
  onResume: () => void;
  onApply: () => void;
  onCancelPreview: () => void;
  onPreviewQueueItem: (queueItemId: string) => void;
  onSaveCrop: (asset: Asset, cropProfile: Asset['crop_profile']) => Promise<void>;
  onSaveCropAndApply: (asset: Asset, cropProfile: Asset['crop_profile']) => Promise<void>;
}

function formatTimeout(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (seconds % 60 === 0) return `${mins}m`;
  return `${mins}m ${seconds % 60}s`;
}

function formatFileSize(bytes: number | undefined): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// Show an existing thumbnail on the first paint. The fitted image is made from
// the same portrait, crop and matte as the panel, before enhancement and dithering.
function FittedPhoto({ asset, url, device, item }: {
  asset: Asset; url: string; device: DeviceSettings; item: QueueItem | null;
}) {
  const [status, setStatus] = useState<'loading' | 'ok' | 'failed'>('loading');
  const crop = item?.fit_mode !== 'contain' ? getEffectiveCropProfile(asset, device) : null;
  return (
    <span className="relative block h-full max-w-full overflow-hidden rounded-lg shadow-xl"
      style={{ aspectRatio: getPreviewAspectRatio(device) }} aria-busy={status === 'loading'}>
      {status !== 'ok' && (
        <img src={asset.thumbnail_url_md || asset.thumbnail_url || asset.original_url} alt=""
          className={crop ? 'absolute max-w-none' : 'absolute inset-0 size-full object-contain'}
          style={crop ? cropProfileToImageStyle(crop) : undefined} />
      )}
      <img src={url} alt={asset.filename_original} draggable={false}
        className={`relative size-full object-contain transition-opacity ${status === 'ok' ? 'opacity-100' : 'opacity-0'}`}
        onLoad={() => setStatus('ok')} onError={() => setStatus('failed')} />
      {status !== 'ok' && (
        <span className="absolute inset-x-0 bottom-0 bg-black/80 py-1.5 text-center text-[11px] text-white">
          {status === 'loading' ? 'Fitting photo…' : 'Thumbnail only'}
        </span>
      )}
    </span>
  );
}

export default function NowPlaying({
  availableModes,
  playbackState,
  playbackSettings,
  deviceSettings,
  queue,
  assets,
  isRendering = false,
  busy,
  onStart,
  onPrevious,
  onPause,
  onResume,
  onApply,
  onPreviewQueueItem,
  onCancelPreview,
  onSaveCrop,
  onSaveCropAndApply,
}: NowPlayingProps) {
  const [showDetail, setShowDetail] = useState(false);
  const [showCropEditor, setShowCropEditor] = useState(false);
  const filmStripRef = useRef<HTMLDivElement | null>(null);
  const queueItemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const hasPositionedFilmStripRef = useRef(false);
  const [clock, setClock] = useState(() => performance.now());

  const {
    activeAsset,
    displayedAsset,
    liveQueueItem,
    selectedQueueItem,
  } = derivePlaybackView(playbackState, queue, assets);
  const displayedUrl = displayedAsset && selectedQueueItem
    ? fittedImageUrl(selectedQueueItem, displayedAsset)
    : displayedAsset?.thumbnail_url_md || displayedAsset?.original_url || playbackState.current_image_url || '';
  const selectedFitMode = selectedQueueItem?.fit_mode ?? 'cover';

  const hasDisplayableImage = Boolean(playbackState.active_asset_id || playbackState.preview_asset_id);
  const effectiveMode: PlaybackState['mode'] = isRendering
    ? (hasDisplayableImage ? 'displaying' : 'idle')
    : playbackState.mode;
  const isPreview = !isRendering && effectiveMode === 'preview';
  const isPaused = playbackState.mode === 'paused';
  const isIdle = effectiveMode === 'idle';
  const hasQueue = queue.length > 0;
  const effectiveTimeout =
    liveQueueItem?.timeout_seconds_override ?? playbackSettings.default_timeout_seconds;
  const selectedTimeout =
    selectedQueueItem?.timeout_seconds_override ?? playbackSettings.default_timeout_seconds;

  const expires = isPaused ? null : playbackState.display_expires_at;
  // Anchor the countdown to the Pi even if the phone clock is inaccurate.
  const elapsed = Math.max(0, Math.floor((clock - (playbackState.observed_at_ms ?? clock)) / 1000));
  const remaining = playbackState.time_remaining_seconds ?? effectiveTimeout;
  const timeRemaining = expires ? Math.max(0, remaining - elapsed) : remaining;

  useEffect(() => {
    if (!expires) return;
    const tick = () => setClock(performance.now());
    const frame = window.requestAnimationFrame(tick);
    const interval = window.setInterval(tick, 1000);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearInterval(interval);
    };
  }, [expires]);

  useEffect(() => {
    const focusedQueueItemId = selectedQueueItem?.id ?? liveQueueItem?.id;
    if (!focusedQueueItemId) {
      hasPositionedFilmStripRef.current = false;
      return;
    }

    const filmStrip = filmStripRef.current;
    const focusedItem = queueItemRefs.current[focusedQueueItemId];
    if (!filmStrip || !focusedItem) {
      return;
    }

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const positionFocusedItem = () => {
      const itemCenter = focusedItem.offsetLeft + focusedItem.clientWidth / 2;
      const viewportLeft = filmStrip.scrollLeft;
      const viewportWidth = filmStrip.clientWidth;
      const comfortableViewportStart = viewportLeft + viewportWidth * 0.28;
      const comfortableViewportEnd = viewportLeft + viewportWidth * 0.72;
      const isComfortablyVisible =
        itemCenter >= comfortableViewportStart && itemCenter <= comfortableViewportEnd;

      if (isComfortablyVisible) {
        hasPositionedFilmStripRef.current = true;
        return;
      }

      const targetScrollLeft = itemCenter - viewportWidth / 2;
      const maxScrollLeft = Math.max(0, filmStrip.scrollWidth - viewportWidth);
      filmStrip.scrollTo({
        left: Math.min(Math.max(0, targetScrollLeft), maxScrollLeft),
        behavior:
          prefersReducedMotion || !hasPositionedFilmStripRef.current ? 'auto' : 'smooth',
      });
      hasPositionedFilmStripRef.current = true;
    };

    const frame = window.requestAnimationFrame(positionFocusedItem);
    return () => window.cancelAnimationFrame(frame);
  }, [liveQueueItem?.id, queue.length, selectedQueueItem?.id]);

  const modeLabel = isPreview ? 'Preview — not yet live' : isPaused ? 'Paused' : 'Live';
  const enabled = queue.filter((item) => item.enabled);
  const nextItem = enabled.find((item) => item.position > (liveQueueItem?.position ?? -1))
    ?? (playbackSettings.loop_enabled ? enabled[0] : null);
  const showUpcoming = !isPreview && !isIdle && !isPaused && playbackSettings.auto_advance_enabled;
  const slideInfo = !playbackSettings.auto_advance_enabled ? 'Auto-advance off' :
    isPaused || !expires ? 'Paused' : timeRemaining > 0 ? formatTimeout(timeRemaining) + ' left' : 'Changing photo…';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-2 pt-3">
        {isIdle || !displayedAsset ? (
          <div className="flex h-[clamp(11rem,32dvh,19rem)] flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border bg-card px-6 text-center">
            <ImageIcon className="size-8 text-primary" />
            <h2 className="mt-1 text-base font-semibold">{isRendering ? 'Rendering to device…' : 'No photo on display'}</h2>
            {!isRendering && (
              <p className="text-sm text-muted-foreground">
                {enabled.length ? 'Start the slideshow or choose a photo below.' :
                  hasQueue ? 'Enable a photo in the queue to get started.' : 'Upload your first photo in the Library.'}
              </p>
            )}
          </div>
        ) : (
          <>
            <button type="button" className="relative flex h-[clamp(13rem,36dvh,24rem)] [@media(min-height:760px)]:h-[min(41dvh,26rem)] w-full cursor-zoom-in items-center justify-center overflow-hidden rounded-2xl bg-neutral-900 shadow-sm"
              onClick={() => setShowDetail(true)}>
              <span className="sr-only">Open photo details</span>
              <span aria-hidden="true" className="absolute -inset-6 bg-cover bg-center opacity-55 blur-2xl"
                style={{ backgroundImage: `url("${displayedAsset.thumbnail_url}")` }} />
              <span className="absolute inset-0 bg-black/25" />
              <span className="relative flex h-full w-full items-center justify-center py-3">
                <FittedPhoto key={displayedUrl} asset={displayedAsset} url={displayedUrl}
                  device={deviceSettings} item={selectedQueueItem} />
              </span>
              <span role="status" className="absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-full bg-black/80 px-2.5 py-1.5 text-xs font-medium text-white">
                {isRendering ? <LoaderCircle className="size-3.5 animate-spin" /> :
                  <span className={`size-2 rounded-full ${isPreview || isPaused ? 'bg-amber-300' : 'bg-emerald-400'}`} />}
                {isRendering ? 'Rendering to device…' : modeLabel}
              </span>
              <span className="absolute bottom-2.5 right-2.5 rounded-full bg-black/65 p-2 text-white">
                <Maximize2 className="size-4" />
              </span>
            </button>
            <div className="mt-3 flex min-w-0 items-start gap-2">
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-base font-semibold">{displayedAsset.filename_original}</h2>
                {displayedAsset.caption && <p className="truncate text-sm text-muted-foreground">{displayedAsset.caption}</p>}
              </div>
              {!isRendering && (
                <div className="mt-1 flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                  <Clock className="size-3.5" />
                  <span>{isPreview ? formatTimeout(selectedTimeout) : slideInfo}</span>
                </div>
              )}
            </div>

            <div className="mb-4 mt-3 flex gap-2">
              {!!availableModes?.length && <InkPreview settings={deviceSettings} selection={playbackState} modes={availableModes} disabled={busy} />}
              {selectedFitMode === 'cover' && (
                <Button variant="outline" disabled={busy} className="h-10 w-full gap-1.5 rounded-xl bg-card px-2 text-xs"
                  onClick={() => setShowCropEditor(true)}>
                  <Crop /> Edit crop
                </Button>
              )}
            </div>
          </>
        )}

        {hasQueue && (
          <div className="mb-2 mt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                Queue <span className="font-normal tabular-nums text-muted-foreground">
                  {selectedQueueItem ? `· ${selectedQueueItem.position + 1} of ${queue.length}` : `· ${queue.length}`}
                </span>
              </h3>
              <div className="flex gap-2 text-xs text-muted-foreground">
                {playbackSettings.loop_enabled && <span className="flex items-center gap-1"><Repeat className="size-3.5" />Loop</span>}
                {playbackSettings.shuffle_enabled && <span className="flex items-center gap-1"><Shuffle className="size-3.5" />Shuffle</span>}
              </div>
            </div>
            <div ref={filmStripRef}
              className="relative -mx-4 overflow-x-auto px-4 py-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <div className="flex min-w-max gap-3">
                {queue.map((item) => {
                  const isLive = item.id === liveQueueItem?.id;
                  const selected = item.id === selectedQueueItem?.id;
                  return (
                    <button key={item.id} type="button" onClick={() => onPreviewQueueItem(item.id)}
                      aria-pressed={selected}
                      title={item.asset.filename_original}
                      className="w-[4.25rem] shrink-0 rounded-xl text-left disabled:cursor-default"
                      disabled={busy || (!item.enabled && !isLive)}
                      ref={(node) => { queueItemRefs.current[item.id] = node; }}>
                      <span className={`relative block h-[5.25rem] overflow-hidden rounded-xl border border-border/60 ${
                        selected ? 'ring-2 ring-primary ring-offset-2 ring-offset-background' : ''
                      } ${item.enabled ? '' : 'opacity-50 grayscale'}`}>
                        <img src={item.asset.thumbnail_url || item.asset.original_url} alt=""
                          className="size-full object-cover" loading="lazy" />
                        <span className="absolute left-1 top-1 min-w-5 rounded-md bg-black/75 px-1.5 text-center text-[11px] font-medium leading-5 text-white">
                          {item.position + 1}
                        </span>
                        {(isLive || selected) && (
                          <span className={`absolute inset-x-0 bottom-0 py-1 text-center text-[11px] font-semibold text-white ${
                            isLive ? 'bg-emerald-900/95' : 'bg-amber-950/95'
                          }`}>{isLive ? 'Live' : 'Preview'}</span>
                        )}
                      </span>
                      <span className="sr-only">Preview {item.asset.filename_original}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
        {isPreview && activeAsset && <p className="truncate text-xs text-muted-foreground">On display · {activeAsset.filename_original}</p>}
        {showUpcoming && (
          <p className="truncate text-xs text-muted-foreground">
            {enabled.length === 0 ? 'No more enabled photos' : playbackSettings.shuffle_enabled && enabled.length > 1
              ? 'Up next · A random enabled photo'
              : !nextItem ? 'Last photo · Playback will pause'
              : nextItem.id === liveQueueItem?.id ? 'Only one photo enabled' : `Up next · ${nextItem.asset.filename_original}`}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-center gap-3 border-t border-border/60 px-4 py-3">
        {isPreview ? (
          <>
            <Button className="h-11 flex-1 rounded-xl" variant="outline" disabled={busy}
              onClick={onCancelPreview}>
              {activeAsset ? 'Back to live' : 'Cancel'}
            </Button>
            <Button className="h-11 flex-1 rounded-xl" disabled={busy} onClick={onApply}>
              <Send /> Apply
            </Button>
          </>
        ) : isIdle ? (
          <Button className="h-11 w-full rounded-xl" disabled={busy || !enabled.length} id="btn-play" onClick={onStart}>
            <Play /> Start slideshow
          </Button>
        ) : (
          <>
            <Button variant="outline" className="size-11 rounded-full bg-card" id="btn-previous"
              aria-label="Show previous photo on display" disabled={busy || !enabled.length} onClick={onPrevious}>
              <SkipBack />
            </Button>
            <Button className="h-11 min-w-32 rounded-full px-5" disabled={busy}
              id={isPaused ? 'btn-play' : 'btn-pause'} onClick={isPaused ? onResume : onPause}>
              {isPaused ? <><Play /> Resume</> : <><Pause /> Pause</>}
            </Button>
            <Button variant="outline" className="size-11 rounded-full bg-card" id="btn-next"
              aria-label="Show next photo on display" disabled={busy || !enabled.length} onClick={onStart}>
              <SkipForward />
            </Button>
          </>
        )}
      </div>

      <Dialog open={showDetail} onOpenChange={setShowDetail}>
        <DialogContent className="mx-auto grid-cols-1 max-h-[94dvh] w-[calc(100vw-1.25rem)] max-w-sm space-y-0 overflow-y-auto rounded-2xl p-0">
          {displayedAsset && (
            <>
              <div className="flex h-[clamp(13rem,44dvh,25rem)] w-full items-center justify-center bg-neutral-900 p-4">
                <FittedPhoto key={displayedUrl} asset={displayedAsset} url={displayedUrl}
                  device={deviceSettings} item={selectedQueueItem} />
              </div>

              <div className="min-w-0 space-y-4 p-4 pt-0">
                <DialogHeader className="space-y-1">
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <DialogTitle className="min-w-0 flex-1 truncate text-base">
                      {displayedAsset.filename_original}
                    </DialogTitle>
                    {selectedQueueItem && (
                      <Badge variant="secondary" className="shrink-0">
                        #{selectedQueueItem.position + 1}
                      </Badge>
                    )}
                  </div>
                  {displayedAsset.caption && (
                    <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{displayedAsset.caption}</p>
                  )}
                </DialogHeader>

                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Eye className="w-3.5 h-3.5" />
                    <span>
                      {isRendering ? 'Applying to device' : isPreview ? 'Previewing' : isPaused ? 'Paused live' : 'Live on device'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Clock className="w-3.5 h-3.5" />
                    <span>{formatTimeout(selectedTimeout)}</span>
                  </div>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <FileText className="w-3.5 h-3.5" />
                    <span>{formatFileSize(displayedAsset.file_size_bytes)}</span>
                  </div>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Clock className="w-3.5 h-3.5" />
                    <span>{formatDate(displayedAsset.created_at)}</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 text-sm text-muted-foreground">
                  <div className="rounded-xl bg-muted/60 px-3 py-2">
                    <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">
                      Resolution
                    </span>
                    <span className="block mt-1">
                      {displayedAsset.width} × {displayedAsset.height}
                    </span>
                  </div>
                  <div className="rounded-xl bg-muted/60 px-3 py-2">
                    <span className="block text-[10px] uppercase tracking-wide text-muted-foreground">
                      Queue
                    </span>
                    <span className="block mt-1">
                      {selectedQueueItem ? `Position ${selectedQueueItem.position + 1}` : 'Not queued'}
                    </span>
                  </div>
                </div>

                {!!availableModes?.length && <InkPreview settings={deviceSettings} selection={playbackState} modes={availableModes} disabled={busy} />}
                <div className="flex gap-2">
                  {selectedFitMode === 'cover' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy} className="flex-1 h-10 text-xs gap-1.5 rounded-lg"
                      onClick={() => setShowCropEditor(true)}
                    >
                      <Crop className="w-3.5 h-3.5" />
                      Edit Crop
                    </Button>
                  )}
                  {isPreview ? (
                    <Button
                      size="sm"
                      disabled={busy} className="flex-1 h-10 text-xs gap-1.5 rounded-lg"
                      onClick={() => {
                        onApply();
                        setShowDetail(false);
                      }}
                    >
                      <Send className="w-3.5 h-3.5" />
                      Apply
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="flex-1 h-10 text-xs rounded-lg"
                      onClick={() => setShowDetail(false)}
                    >
                      Close
                    </Button>
                  )}
                </div>
                {isPreview && activeAsset && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="flex-1 h-10 text-xs rounded-lg"
                    onClick={() => {
                      onCancelPreview();
                      setShowDetail(false);
                    }}
                  >
                    Back to Live
                  </Button>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <CropEditorDialog
        asset={displayedAsset}
        deviceSettings={deviceSettings}
        open={showCropEditor}
        onOpenChange={setShowCropEditor}
        onSave={async (asset, cropProfile) => {
          await onSaveCrop(asset, cropProfile);
        }}
        onSaveAndApply={async (asset, cropProfile) => {
          await onSaveCropAndApply(asset, cropProfile);
          setShowDetail(false);
        }}
      />
    </div>
  );
}

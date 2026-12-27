import { useRef, useState } from 'react';
import { extractErrorMessage } from '@/lib/error';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { Crop, Move, RotateCcw, Send, ZoomIn } from 'lucide-react';
import type { Asset, CropProfile, DeviceSettings } from '@/data/types';
import {
  cropProfileToImageStyle,
  getCropZoom,
  getDefaultCropProfile,
  getEffectiveCropProfile,
  getPreviewAspectRatio,
  setCropZoom,
  translateCropByViewportDelta,
} from '@/lib/crop';

interface CropEditorDialogProps {
  asset: Asset | null;
  deviceSettings: DeviceSettings;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (asset: Asset, cropProfile: CropProfile) => Promise<void>;
  onSaveAndApply?: (asset: Asset, cropProfile: CropProfile) => Promise<void>;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  crop: CropProfile;
}

export default function CropEditorDialog(props: CropEditorDialogProps) {
  if (!props.open || !props.asset) return null;
  return <CropEditor {...props} asset={props.asset} />;
}

function CropEditor({
  asset: selected,
  deviceSettings,
  onOpenChange,
  onSave,
  onSaveAndApply,
}: CropEditorDialogProps & { asset: Asset }) {
  // Keep the edit pinned to the original photo across polls and auto-advance.
  const [asset] = useState(selected);
  const [cropProfile, setCropProfile] = useState(() => getEffectiveCropProfile(asset, deviceSettings));
  const [savingMode, setSavingMode] = useState<'save' | 'apply' | null>(null);
  const [error, setError] = useState('');
  const dragStateRef = useRef<DragState | null>(null);
  const aspectRatio = getPreviewAspectRatio(deviceSettings);
  const zoomValue = getCropZoom(cropProfile, asset, deviceSettings);
  const previewStyle = cropProfileToImageStyle(cropProfile);
  const changed = asset.id !== selected.id;

  function move(crop: CropProfile, dx: number, dy: number, viewport: HTMLDivElement) {
    const rect = viewport.getBoundingClientRect();
    setCropProfile(translateCropByViewportDelta(
      crop, dx, dy, rect.width, rect.height, asset, deviceSettings
    ));
  }

  const handleSave = async (mode: 'save' | 'apply') => {
    if (savingMode) return;
    setSavingMode(mode);
    setError('');
    try {
      const save = mode === 'apply' && onSaveAndApply ? onSaveAndApply : onSave;
      await save(asset, cropProfile);
      onOpenChange(false);
    } catch (failure) {
      setError(extractErrorMessage(failure));
    } finally {
      setSavingMode(null);
    }
  };

  return (
    <Dialog open onOpenChange={(value) => { if (!savingMode) onOpenChange(value); }}>
      <DialogContent className="mx-auto flex max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-md flex-col rounded-2xl p-0 overflow-hidden">
        <div className="bg-card border-b border-border/50 px-4 py-2.5">
          <DialogHeader className="space-y-0">
            <DialogTitle className="flex items-center gap-2 text-base">
              <Crop className="w-4 h-4 text-primary" />
              Edit crop
            </DialogTitle>
            <DialogDescription className="sr-only">
              Drag to reposition or use the arrow keys to move the photo. Hold Shift to move further.
            </DialogDescription>
          </DialogHeader>
        </div>

        <div className="flex-1 overflow-y-auto p-4 pt-3 space-y-3">
          <div
            tabIndex={0}
            role="group"
            aria-label="Move photo with arrow keys"
            className="relative mx-auto overflow-hidden rounded-2xl bg-black shadow-inner touch-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            style={{
              aspectRatio: `${aspectRatio}`,
              height: `min(50dvh, calc((100vw - 3rem) / ${aspectRatio}))`,
              width: 'auto',
              maxWidth: '100%',
            }}
            onKeyDown={(event) => {
              if (savingMode) return;
              const step = event.shiftKey ? 30 : 5;
              const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
              const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
              if (!dx && !dy) return;
              event.preventDefault();
              move(cropProfile, dx, dy, event.currentTarget);
            }}
            onPointerDown={(event) => {
              if (!event.isPrimary || savingMode || event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              dragStateRef.current = {
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                crop: cropProfile,
              };
            }}
            onPointerMove={(event) => {
              const drag = dragStateRef.current;
              if (!drag || drag.pointerId !== event.pointerId || savingMode) return;
              move(drag.crop, event.clientX - drag.startX, event.clientY - drag.startY, event.currentTarget);
            }}
            onLostPointerCapture={() => { dragStateRef.current = null; }}
          >
            <img
              src={asset.original_url}
              alt={asset.filename_original}
              className="absolute max-w-none select-none"
              draggable={false}
              style={previewStyle}
            />
            <div className="pointer-events-none absolute inset-0 border-[1.5px] border-white/50 shadow-[inset_0_0_0_9999px_rgba(0,0,0,0.28)]" />
            <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
              {Array.from({ length: 9 }).map((_, index) => (
                <div key={index} className="border border-white/12" />
              ))}
            </div>
            <div className="absolute bottom-3 left-3 inline-flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-medium text-white/90">
              <Move className="w-3.5 h-3.5" />
              Drag to reposition
            </div>
          </div>

          <div className="rounded-2xl bg-muted/45 p-3 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <Label className="text-sm font-medium">Zoom</Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs gap-1.5"
                    onClick={() => setCropProfile(getDefaultCropProfile(asset, deviceSettings))}
                    disabled={Boolean(savingMode)}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Saved crops apply whenever this image is rendered in cover mode.
                </p>
              </div>
              <div className="inline-flex items-center gap-1 rounded-full bg-background px-2 py-1 text-xs font-medium">
                <ZoomIn className="w-3.5 h-3.5 text-muted-foreground" />
                {zoomValue.toFixed(1)}×
              </div>
            </div>
            <Slider
              aria-label="Crop zoom"
              aria-valuetext={`${zoomValue.toFixed(2)} times`}
              disabled={Boolean(savingMode)}
              min={1}
              max={6}
              step={0.01}
              value={[zoomValue]}
              onValueChange={([v]) => setCropProfile(setCropZoom(cropProfile, v, asset, deviceSettings))}
            />
          </div>
        </div>

        <div className="border-t border-border/50 p-4 pt-3">
          {changed && <p role="status" className="mb-2 text-sm">The selected photo changed. You can still save this crop.</p>}
          {error && <p role="alert" className="mb-2 text-sm text-destructive">{error}</p>}
          <div className={`grid gap-2 ${onSaveAndApply ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <Button
              type="button"
              variant={onSaveAndApply ? 'secondary' : 'default'}
              className="w-full"
              onClick={() => void handleSave('save')}
              disabled={Boolean(savingMode)}
            >
              {savingMode === 'save' ? 'Saving…' : 'Save crop'}
            </Button>
            {onSaveAndApply && (
              <Button
                type="button"
                className="w-full gap-1.5 px-2"
                onClick={() => void handleSave('apply')}
                disabled={Boolean(savingMode) || changed}
              >
                <Send className="w-4 h-4" />
                {savingMode === 'apply' ? 'Applying…' : 'Save & Apply'}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

import { useEffect, useState } from 'react';
import { Eye, LoaderCircle, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import { Slider } from '@/components/ui/slider';
import { selectionFor, simulatePanel, type Selection } from '@/lib/api';
import { extractErrorMessage } from '@/lib/error';
import { modes as presets } from '@/lib/inks';
import type { DeviceSettings, DitherMode, SelectionState } from '@/data/types';

interface InkPreviewProps {
  settings: DeviceSettings;
  selection: SelectionState | null;
  modes: DitherMode[];
  disabled?: boolean;
}

interface Sample {
  settings: DeviceSettings;
  target: Selection;
}

function useInkSample(sample: Sample, initial: DitherMode | '' = '') {
  const [mode, setMode] = useState(initial);
  const [result, setResult] = useState<{ url?: string; error?: string }>();
  useEffect(() => {
    if (!mode) return;
    const controller = new AbortController();
    let url: string | undefined;
    const settings = {
      ...sample.settings,
      image_settings: { ...sample.settings.image_settings, dither_mode: mode },
    };
    simulatePanel(settings, sample.target, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setResult({ url });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ error: extractErrorMessage(error) });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [sample, mode]);
  function choose(next: DitherMode | '') {
    setResult(undefined);
    setMode(next);
  }
  return { result, mode, choose };
}

function InkDetail({ first, second, label, split }: {
  first: string; second?: string; label: string; split: number;
}) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const style = point ? {
    transform: 'scale(3)', transformOrigin: `${point.x}% ${point.y}%`, imageRendering: 'pixelated' as const,
  } : undefined;
  const clamp = (v: number) => Math.max(0, Math.min(100, v));

  return (
    <button type="button" aria-label={point ? 'Fit photo after inspecting ink dots' : '3× zoom to inspect ink dots'} aria-pressed={!!point}
      className={`relative mx-auto w-full overflow-hidden rounded-lg bg-muted ${point ? 'cursor-zoom-out' : 'cursor-zoom-in'}`}
      style={{ maxWidth: 'max(9rem, calc(54dvh * 0.6))' }}
      onClick={(event) => {
        if (point) return setPoint(null);
        const box = event.currentTarget.getBoundingClientRect();
        setPoint(event.detail ? {
          x: clamp(100 * (event.clientX - box.left) / box.width),
          y: clamp(100 * (event.clientY - box.top) / box.height),
        } : { x: 50, y: 50 });
      }}
      onKeyDown={(event) => {
        if (!point) return;
        const dx = event.key === 'ArrowLeft' ? -10 : event.key === 'ArrowRight' ? 10 : 0;
        const dy = event.key === 'ArrowUp' ? -10 : event.key === 'ArrowDown' ? 10 : 0;
        if (dx || dy) {
          event.preventDefault();
          setPoint({ x: clamp(point.x + dx), y: clamp(point.y + dy) });
        }
      }}>
      <img src={first} alt="Simulated ink pattern" draggable={false} className="w-full" style={style} />
      {second && (
        <>
          <span className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${split}%)` }}>
            <img src={second} alt={`Comparison using ${label}`} draggable={false} className="w-full" style={style} />
          </span>
          <span className="absolute inset-y-0 w-px bg-white shadow-[0_0_0_1px_#0007]" style={{ left: `${split}%` }} />
        </>
      )}
      <span className="absolute bottom-2 right-2 flex items-center gap-1 rounded-full bg-black/80 px-2.5 py-1.5 text-xs text-white">
        {point ? <><ZoomOut className="size-4" /> Fit</> : <><ZoomIn className="size-4" /> 3×</>}
      </span>
    </button>
  );
}

function Comparison({ settings, target, modes }: Sample & { modes: DitherMode[] }) {
  // Pin the target and all other controls when the dialog opens. Only the
  // chosen dither method should differ between the two simulated frames.
  const [sample] = useState({ settings, target });
  const [split, setSplit] = useState(50);
  const mode = sample.settings.image_settings.dither_mode ?? 'classic';
  const { result: first } = useInkSample(sample, mode);
  const { result: second, mode: compare, choose } = useInkSample(sample);
  const changed = sample.target.asset_id !== target.asset_id || sample.target.queue_item_id !== target.queue_item_id;
  const loading = !first || (compare && !second);
  const error = first?.error || second?.error;

  return (
    <>
      <DialogHeader className="pr-7 text-left">
        <DialogTitle className="text-base">Six-colour preview</DialogTitle>
        <DialogDescription className="text-xs">
          Estimated inks only. Your settings and display stay unchanged.
        </DialogDescription>
      </DialogHeader>
      <div className="flex items-center justify-between gap-2 text-xs font-semibold">
        <span>{presets[mode].label}</span>
        {second?.url && compare && <span className="text-right">{presets[compare].label}</span>}
      </div>
      {first?.url && <InkDetail first={first.url} second={second?.url}
        label={compare ? presets[compare].label : ''} split={split} />}
      {loading && <div role="status" className="flex items-center justify-center gap-2 py-2 text-sm">
        <LoaderCircle className="size-4 animate-spin" /> Preparing preview…
      </div>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {second?.url && compare && (
        <Slider min={0} max={100} value={[split]} onValueChange={([v]) => setSplit(v)}
          aria-label="Comparison divider" aria-valuetext={`${split}% ${presets[mode].label}, ${100 - split}% ${presets[compare].label}`} />
      )}
      {changed ? (
        <p role="status" className="text-sm">The photo changed. Reopen Preview inks to see the new selection.</p>
      ) : first?.url && modes.length > 1 && (
        <label className="flex flex-wrap items-center gap-2 text-xs font-medium">
          Compare with
          <select className="h-10 min-w-0 max-w-full flex-1 rounded-xl border border-border bg-card px-2 text-sm"
            value={compare} onChange={(event) => { choose(event.target.value as DitherMode | ''); setSplit(50); }}>
            <option value="">Off</option>
            {modes.filter((key) => key !== mode && presets[key]).map((key) => (
              <option key={key} value={key}>{presets[key].label.split(' · ')[0]}</option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

export default function InkPreview({ settings, selection, modes, disabled }: InkPreviewProps) {
  const target = selection && (selection.preview_asset_id || selection.active_asset_id)
    ? selectionFor(selection) : null;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button disabled={disabled || !target} variant="outline" size="sm" className="h-10 w-full gap-1.5 rounded-xl bg-card px-2 text-xs">
          <Eye className="h-4 w-4" /> Preview inks
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[94dvh] w-[calc(100vw-1.5rem)] max-w-lg grid-cols-1 gap-3 overflow-y-auto rounded-2xl p-4">
        {target ? <Comparison settings={settings} target={target} modes={modes} />
          : <DialogTitle>Choose a photo in Now Playing first.</DialogTitle>}
      </DialogContent>
    </Dialog>
  );
}

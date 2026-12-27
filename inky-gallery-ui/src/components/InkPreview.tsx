import { useEffect, useState } from 'react';
import { Eye, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import { simulatePanel } from '@/lib/api';
import type { DeviceSettings } from '@/data/types';

interface InkPreviewProps {
  settings: DeviceSettings;
  disabled?: boolean;
}

export default function InkPreview({ settings, disabled }: InkPreviewProps) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let url: string | undefined;
    simulatePanel(settings, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setPreview(url);
    }).catch((e) => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [settings, open]);

  return (
    <Dialog open={open} onOpenChange={(v) => {
      setPreview('');
      setError('');
      setOpen(v);
    }}>
      <DialogTrigger asChild>
        <Button disabled={disabled} variant="outline" size="sm" className="w-full gap-2 rounded-lg">
          <Eye className="h-4 w-4" /> Preview inks
        </Button>
      </DialogTrigger>
      <DialogContent className="w-[calc(100vw-1.5rem)] max-w-sm max-h-[94dvh] overflow-y-auto rounded-2xl p-4">
        <DialogHeader>
          <DialogTitle className="text-base">Six-colour preview</DialogTitle>
          <DialogDescription className="text-xs">
            Estimated ink colours for the selected photo. The display stays unchanged.
          </DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="text-destructive text-sm">{error}</p> :
          preview ? <img src={preview} alt="Simulated ink pattern" className="max-h-[68dvh] w-full object-contain" /> :
          <div role="status" className="h-40 flex gap-2 items-center justify-center text-sm">
            <LoaderCircle className="size-4 animate-spin" /> Preparing preview…
          </div>}
      </DialogContent>
    </Dialog>
  );
}

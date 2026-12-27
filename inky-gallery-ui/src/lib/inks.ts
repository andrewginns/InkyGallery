import type { DitherMode } from '@/data/types';

export const modes: Record<DitherMode, { label: string; help: string }> = {
  photo: { label: 'Photo · Paper white', help: 'Preserves light skin tones and pale skies. Start at brightness 1.00.' },
  fine: { label: 'Fine photo · Burkes + DBS', help: 'Refines the ink pattern for viewing at a distance. The first render takes several seconds.' },
  atkinson: { label: 'Atkinson', help: 'More contrast at edges. Some highlights and shadows may lose detail.' },
  graphics: { label: 'Graphics · Neutral text', help: 'Uses pure ink colours to keep grey type and lines free of coloured speckles.' },
  classic: { label: 'Classic · Floyd–Steinberg', help: 'Original Gallery rendering. For a darker photo, try brightness 0.85.' },
};

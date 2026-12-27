import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Search,
  Upload,
  Heart,
  Star,
  ListPlus,
  Trash2,
  Edit3,
  X,
  CheckSquare,
  Square,
  ImageIcon,
  ArrowUpDown,
  Clock,
  Crop,
  FileText,
  Send,
} from 'lucide-react';
import type { Asset, DeviceSettings } from '@/data/types';
import CropEditorDialog from '@/components/CropEditorDialog';
import {
  cropProfileToImageStyle,
  getEffectiveCropProfile,
  getPreviewAspectRatio,
} from '@/lib/crop';

interface LibraryProps {
  assets: Asset[];
  deviceSettings: DeviceSettings;
  onApplyNow: (assetId: string) => void;
  onAddToQueue: (assetIds: string[]) => Promise<boolean>;
  onUpload: (
    files: File[],
    options: { duplicatePolicy: 'reject' | 'reuse_existing' | 'keep_both'; autoAddToQueue: boolean }
  ) => Promise<boolean>;
  errorMessage: string | null;
  onToggleFavorite: (asset: Asset) => void;
  onSaveCaption: (asset: Asset, caption: string | null) => void;
  onSaveCrop: (asset: Asset, cropProfile: Asset['crop_profile']) => Promise<void>;
  onDelete: (assetIds: string[]) => Promise<boolean>;
  busy?: boolean;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export default function Library({
  assets,
  deviceSettings,
  onApplyNow,
  onAddToQueue,
  onUpload,
  onToggleFavorite,
  onSaveCaption,
  onSaveCrop,
  onDelete,
  errorMessage,
  busy = false,
}: LibraryProps) {
  type PendingUpload = {
    id: string;
    file: File;
    previewUrl: string;
  };

  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState('uploaded_newest');
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const detailAsset = detailId ? assets.find((asset) => asset.id === detailId) ?? null : null;
  const [showCropEditor, setShowCropEditor] = useState(false);
  const [showUploadDialog, setShowUploadDialog] = useState(false);
  const [duplicatePolicy, setDuplicatePolicy] = useState<'reject' | 'reuse_existing' | 'keep_both'>('reuse_existing');
  const [autoAddToQueue, setAutoAddToQueue] = useState(true);
  const [pendingUploads, setPendingUploads] = useState<PendingUpload[]>([]);
  const [brokenPreviewIds, setBrokenPreviewIds] = useState<Set<string>>(new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewUrls = useRef(new Set<string>());
  const [uploadFailed, setUploadFailed] = useState(false);
  const bytes = pendingUploads.reduce((total, item) => total + item.file.size, 0);
  const tooLarge = pendingUploads.find((item) => item.file.size > 20 * 1024 * 1024);
  const validation = tooLarge
    ? `${tooLarge.file.name} exceeds 20 MiB. Remove it to continue.`
    : bytes >= 64 * 1024 * 1024 ? 'Choose fewer photos. One batch must be under 64 MiB.' : null;

  const clearPendingUploads = () => {
    for (const url of previewUrls.current) URL.revokeObjectURL(url);
    previewUrls.current.clear();
    setUploadFailed(false);
    setPendingUploads([]);
    setBrokenPreviewIds(new Set());
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  useEffect(() => {
    const urls = previewUrls.current;
    return () => { for (const url of urls) URL.revokeObjectURL(url); };
  }, []);

  const filteredAssets = assets
    .filter((a) => {
      if (showFavoritesOnly && !a.favorite) return false;
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        return (
          a.filename_original.toLowerCase().includes(q) ||
          (a.caption ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    })
    .sort((a, b) => {
      switch (sortMode) {
        case 'name_asc':
          return a.filename_original.localeCompare(b.filename_original);
        case 'name_desc':
          return b.filename_original.localeCompare(a.filename_original);
        case 'uploaded_oldest':
          return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        default:
          return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }
    });

  const toggleSelect = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
    setSelectionMode(false);
  };

  const handleDelete = async (assetIds: string[]) => {
    if (assetIds.length === 0) {
      return;
    }
    const confirmed = window.confirm(
      assetIds.length === 1
        ? 'Delete this image from the library and queue?'
        : `Delete ${assetIds.length} images from the library and queue?`
    );
    if (!confirmed) {
      return;
    }
    if (!await onDelete(assetIds)) return;
    if (detailAsset && assetIds.includes(detailAsset.id)) {
      setDetailId(null);
    }
    clearSelection();
  };

  const handleChooseFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    clearPendingUploads();
    setPendingUploads(files.map((file, index) => {
      const previewUrl = URL.createObjectURL(file);
      previewUrls.current.add(previewUrl);
      return { id: String(index), file, previewUrl };
    }));
  };

  const handleSubmitUpload = async () => {
    if (!pendingUploads.length) {
      fileInputRef.current?.click();
      return;
    }
    if (validation || busy) return;
    setUploadFailed(false);
    const success = await onUpload(pendingUploads.map((item) => item.file), { duplicatePolicy, autoAddToQueue });
    if (!success) {
      setUploadFailed(true);
      return;
    }
    clearPendingUploads();
    setAutoAddToQueue(true);
    setDuplicatePolicy('reuse_existing');
    setShowUploadDialog(false);
  };

  const removePendingUpload = (uploadId: string) => {
    const upload = pendingUploads.find((entry) => entry.id === uploadId);
    if (!upload || busy) return;
    URL.revokeObjectURL(upload.previewUrl);
    previewUrls.current.delete(upload.previewUrl);
    setUploadFailed(false);
    setPendingUploads((items) => items.filter((item) => item.id !== uploadId));
  };

  const detailPreviewAspectRatio = detailAsset ? getPreviewAspectRatio(deviceSettings) : 1;
  const detailPreviewCrop = detailAsset ? getEffectiveCropProfile(detailAsset, deviceSettings) : null;

  return (
    <div className="flex flex-col h-full">
      {/* Header with search */}
      <div className="px-4 pt-3 pb-2 space-y-3">
        {/* Search bar */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            aria-label="Search images" placeholder="Search images…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9 pr-9 h-10 bg-card border-border/60 rounded-xl text-sm"
            id="library-search"
          />
          {searchQuery && (
            <button
              aria-label="Clear search" onClick={() => setSearchQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Toolbar */}
        <div className="flex items-center gap-1.5">
          <Button
            variant={showFavoritesOnly ? 'default' : 'outline'}
            size="sm"
            className="size-10 shrink-0 rounded-xl p-0"
            aria-pressed={showFavoritesOnly}
            aria-label="Favorites only"
            title="Favorites only"
            onClick={() => setShowFavoritesOnly(!showFavoritesOnly)}
            id="filter-favorites"
          >
            <Star className={`w-3.5 h-3.5 ${showFavoritesOnly ? 'fill-current' : ''}`} />
          </Button>

          <Select value={sortMode} onValueChange={setSortMode}>
            <SelectTrigger aria-label="Sort library" className="h-10 min-w-0 flex-1 rounded-xl bg-card px-2 text-xs" id="sort-select">
              <ArrowUpDown className="mr-1 hidden size-3.5 min-[370px]:block" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="uploaded_newest">Newest first</SelectItem>
              <SelectItem value="uploaded_oldest">Oldest first</SelectItem>
              <SelectItem value="name_asc">Name A–Z</SelectItem>
              <SelectItem value="name_desc">Name Z–A</SelectItem>
            </SelectContent>
          </Select>

          {!selectionMode ? (
            <>
              <Button
                variant="ghost"
                size="icon"
                className="size-10 shrink-0 rounded-xl" aria-label="Select photos"
                onClick={() => setSelectionMode(true)}
                id="btn-select-mode"
              >
                <CheckSquare className="w-4 h-4" />
              </Button>
              <Button
                size="sm"
                className="h-10 shrink-0 gap-1.5 rounded-xl px-2 text-xs min-[370px]:px-3"
                onClick={() => setShowUploadDialog(true)}
                id="btn-upload"
                disabled={busy}
              >
                <Upload className="w-3.5 h-3.5" />
                Upload
              </Button>
            </>
          ) : (
            <>
              <span className="text-xs text-muted-foreground" aria-live="polite">
                {selectedIds.size} selected
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={clearSelection}
              >
                Cancel
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Selection action bar */}
      {selectionMode && selectedIds.size > 0 && (
        <div className="px-4 py-2 bg-accent/60 border-y border-border/50 flex items-center gap-2 animate-fade-in">
          <Button
            size="sm"
            variant="secondary"
            className="h-10 text-xs gap-1 rounded-lg"
            onClick={async () => {
              if (await onAddToQueue(Array.from(selectedIds))) clearSelection();
            }}
            disabled={busy}
          >
            <ListPlus className="w-3.5 h-3.5" />
            Add to Queue
          </Button>
          <div className="flex-1" />
          <Button
            size="sm"
            variant="ghost"
            className="h-10 text-xs gap-1 rounded-lg text-destructive hover:text-destructive"
            onClick={() => handleDelete(Array.from(selectedIds))}
            disabled={busy}
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </Button>
        </div>
      )}

      {/* Grid */}
      <div className="flex-1 overflow-auto px-4 pt-2 pb-4">
        {filteredAssets.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center py-16">
            {searchQuery || showFavoritesOnly ? (
              <>
                <Search className="w-10 h-10 text-muted-foreground/40 mb-3" />
                <p className="text-sm font-medium text-muted-foreground">No images found</p>
                <p className="text-xs text-muted-foreground mt-1">
                  Try a different search or clear filters
                </p>
              </>
            ) : (
              <>
                <ImageIcon className="w-10 h-10 text-muted-foreground/40 mb-3" />
                <p className="text-sm font-medium text-muted-foreground">
                  Your library is empty
                </p>
                <p className="text-xs text-muted-foreground mt-1 mb-4">
                  Upload some images to get started
                </p>
                <Button
                  size="sm"
                  className="gap-1.5"
                  onClick={() => setShowUploadDialog(true)}
                >
                  <Upload className="w-4 h-4" />
                  Upload Images
                </Button>
              </>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-5">
            {filteredAssets.map((asset) => (
              <div
                key={asset.id}
                className="relative group"
              >
                <button
                  className={`relative w-full aspect-square rounded-lg overflow-hidden transition-transform duration-200 ease-out focus:outline-none focus:ring-2 focus:ring-primary/50 active:scale-[0.985] ${
                    selectedIds.has(asset.id)
                      ? 'ring-2 ring-primary ring-offset-2 ring-offset-background'
                      : ''
                  }`}
                  onClick={() => {
                    if (selectionMode) {
                      toggleSelect(asset.id);
                    } else {
                      setDetailId(asset.id);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (!selectionMode) {
                      setSelectionMode(true);
                      toggleSelect(asset.id);
                    }
                  }}
                  aria-label={asset.filename_original}
                  aria-pressed={selectionMode ? selectedIds.has(asset.id) : undefined}
                  id={`asset-${asset.id}`}
                >
                  <img
                    src={asset.thumbnail_url || asset.original_url}
                    alt={asset.filename_original}
                    className="w-full h-full object-cover"
                    loading="lazy"
                  />

                  {/* Selection checkbox overlay */}
                  {selectionMode && (
                    <div className="absolute top-1.5 left-1.5">
                      {selectedIds.has(asset.id) ? (
                        <div className="w-5 h-5 rounded bg-primary flex items-center justify-center">
                          <CheckSquare className="w-3.5 h-3.5 text-primary-foreground" />
                        </div>
                      ) : (
                        <div className="w-5 h-5 rounded border-2 border-white/80 bg-black/30 backdrop-blur-sm">
                          <Square className="w-3.5 h-3.5 text-transparent" />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Favorite indicator */}
                  {asset.favorite && !selectionMode && (
                    <div className="absolute top-1.5 right-1.5">
                      <Heart className="w-4 h-4 text-rose-400 fill-rose-400 drop-shadow" />
                    </div>
                  )}

                  {/* Hover overlay */}
                  {!selectionMode && (
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-colors flex items-end">
                      <div className="w-full p-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
                        <p className="text-[10px] text-white font-medium truncate drop-shadow">
                          {asset.filename_original}
                        </p>
                      </div>
                    </div>
                  )}
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Result count */}
        {filteredAssets.length > 0 && (
          <p className="text-center text-xs text-muted-foreground mt-4 mb-2">
            {filteredAssets.length} image{filteredAssets.length !== 1 ? 's' : ''}
            {showFavoritesOnly ? ' (favorites)' : ''}
          </p>
        )}
      </div>

      {/* Asset Detail Dialog */}
      <Dialog open={!!detailAsset} onOpenChange={() => setDetailId(null)}>
        <DialogContent className="mx-auto grid-cols-1 max-h-[93dvh] w-[calc(100vw-1.25rem)] max-w-sm overflow-y-auto rounded-2xl p-0">
          {detailAsset && (
            <>
              {/* Image preview */}
              <div className="relative w-full bg-black/90" style={{ paddingBottom: '60%' }}>
                <div className="absolute inset-0 flex items-center justify-center p-4">
                  <div
                    style={{ aspectRatio: `${detailPreviewAspectRatio}` }}
                    className="relative h-full max-w-full overflow-hidden rounded-lg"
                  >
                    <img
                      src={detailAsset.original_url}
                      alt={detailAsset.filename_original}
                      className={
                        detailPreviewCrop
                          ? 'absolute max-w-none select-none'
                          : 'absolute inset-0 h-full w-full object-contain'
                      }
                      style={detailPreviewCrop ? cropProfileToImageStyle(detailPreviewCrop) : undefined}
                      draggable={false}
                    />
                  </div>
                </div>
              </div>

              <div className="p-4 space-y-4">
                <DialogHeader className="space-y-1">
                  <div className="flex items-start justify-between gap-3">
                    <DialogTitle className="min-w-0 text-left text-base [overflow-wrap:anywhere]">
                      {detailAsset.filename_original}
                    </DialogTitle>
                    {detailAsset.crop_profile && (
                      <Badge variant="secondary" className="shrink-0 text-[10px] px-2 py-0 h-6">
                        Saved crop
                      </Badge>
                    )}
                  </div>
                  {detailAsset.caption && (
                    <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{detailAsset.caption}</p>
                  )}
                </DialogHeader>

                {/* Metadata */}
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>{detailAsset.width} × {detailAsset.height}</span>
                  </div>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <FileText className="w-3.5 h-3.5" />
                    <span>{formatFileSize(detailAsset.file_size_bytes)}</span>
                  </div>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Clock className="w-3.5 h-3.5" />
                    <span>{formatDate(detailAsset.created_at)}</span>
                  </div>
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Heart className={`w-3.5 h-3.5 ${detailAsset.favorite ? 'fill-rose-400 text-rose-400' : ''}`} />
                    <span>{detailAsset.favorite ? 'Favorited' : 'Not favorited'}</span>
                  </div>
                </div>

                {errorMessage && <p role="alert" className="text-sm text-destructive">{errorMessage}</p>}
                {/* Actions */}
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    className="flex-1 h-10 text-xs gap-1 px-2 rounded-lg"
                    onClick={() => {
                      onApplyNow(detailAsset.id);
                      setDetailId(null);
                    }}
                    id="detail-apply-now"
                    disabled={busy}
                  >
                    <Send className="w-3.5 h-3.5" />
                    Apply Now
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="flex-1 h-10 text-xs gap-1 px-2 rounded-lg"
                    onClick={() => setShowCropEditor(true)}
                    disabled={busy}
                  >
                    <Crop className="w-3.5 h-3.5" />
                    Edit Crop
                  </Button>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="flex-1 h-10 text-xs gap-1 px-2 rounded-lg"
                    onClick={async () => {
                      if (await onAddToQueue([detailAsset.id])) setDetailId(null);
                    }}
                    id="detail-add-queue"
                    disabled={busy}
                  >
                    <ListPlus className="w-3.5 h-3.5" />
                    Add to Queue
                  </Button>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="flex-1 h-10 text-xs gap-1 px-1"
                    onClick={() => {
                      onToggleFavorite(detailAsset);
                    }}
                    disabled={busy}
                  >
                    <Heart className="w-3.5 h-3.5" />
                    {detailAsset.favorite ? 'Unfavorite' : 'Favorite'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="flex-1 h-10 text-xs gap-1 px-1"
                    onClick={() => {
                      const nextCaption = window.prompt(
                        `Caption for ${detailAsset.filename_original}`,
                        detailAsset.caption || ''
                      );
                      if (nextCaption === null) {
                        return;
                      }
                      onSaveCaption(detailAsset, nextCaption.trim() || null);
                    }}
                    disabled={busy}
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    Edit Caption
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Delete photo"
                    className="size-10 shrink-0 px-1 text-destructive hover:text-destructive"
                    onClick={() => handleDelete([detailAsset.id])}
                    disabled={busy}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <CropEditorDialog
        asset={detailAsset}
        deviceSettings={deviceSettings}
        open={showCropEditor}
        onOpenChange={setShowCropEditor}
        onSave={async (asset, cropProfile) => {
          await onSaveCrop(asset, cropProfile);
        }}
        onSaveAndApply={
          detailAsset
            ? async (asset, cropProfile) => {
                await onSaveCrop(asset, cropProfile);
                onApplyNow(asset.id);
                setDetailId(null);
              }
            : undefined
        }
      />

      {/* Upload Dialog */}
      <Dialog
        open={showUploadDialog}
        onOpenChange={(open) => {
          if (busy) return;
          setShowUploadDialog(open);
          if (!open) {
            clearPendingUploads();
            setAutoAddToQueue(true);
            setDuplicatePolicy('reuse_existing');
          }
        }}
      >
        <DialogContent className="mx-auto grid-cols-1 max-h-[93dvh] w-[calc(100vw-1.25rem)] max-w-sm overflow-y-auto rounded-2xl p-4">
          <DialogHeader>
            <DialogTitle>Upload Images</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="sr-only" role="status">{busy ? 'Uploading photos' : ''}</div>
            <button
              type="button"
              className="w-full border-2 border-dashed border-border rounded-xl p-4 flex flex-col items-center gap-2 cursor-pointer hover:border-primary/50 hover:bg-accent/30 transition-colors"
              onClick={() => fileInputRef.current?.click()}
              disabled={busy}
            >
              <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center">
                <Upload className="w-5 h-5 text-primary" />
              </div>
              <div className="text-center">
                <p className="text-sm font-medium">
                  {pendingUploads.length > 0
                    ? `${pendingUploads.length} file${pendingUploads.length === 1 ? '' : 's'} selected`
                    : 'Tap to choose files'}
                </p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {pendingUploads.length > 0
                    ? 'Tap again to replace this selection'
                    : '20 MiB per photo · 64 MiB per batch'}
                </p>
              </div>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/heic,image/heif"
              multiple
              className="hidden"
              onChange={handleChooseFiles}
            />

            {pendingUploads.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <p className="text-xs font-medium text-muted-foreground">
                    Review · {formatFileSize(bytes)}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {pendingUploads.length} selected
                  </p>
                </div>
                <div className="max-h-52 overflow-auto rounded-xl border border-border/60 bg-card p-2">
                  <div className="grid grid-cols-3 gap-2">
                    {pendingUploads.map((upload) => (
                      <div
                        key={upload.id}
                        className="min-w-0 rounded-lg bg-background/80 p-1"
                      >
                        <div className="relative aspect-[3/4] overflow-hidden rounded-md bg-muted">
                          {upload.previewUrl && !brokenPreviewIds.has(upload.id) ? (
                            <img
                              src={upload.previewUrl} loading="lazy"
                              alt={upload.file.name}
                              className="h-full w-full object-cover"
                              draggable={false}
                              onError={() => {
                                setBrokenPreviewIds((current) => {
                                  const next = new Set(current);
                                  next.add(upload.id);
                                  return next;
                                });
                              }}
                            />
                          ) : (
                            <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-muted/80 px-2 text-center">
                              <ImageIcon className="h-6 w-6 text-muted-foreground" />
                              <p className="line-clamp-2 text-[11px] font-medium text-muted-foreground">
                                Preview unavailable
                              </p>
                            </div>
                          )}
                          <button
                            type="button"
                            className="absolute right-1.5 top-1.5 rounded-full bg-black/60 p-1 text-white transition hover:bg-black/75"
                            onClick={() => removePendingUpload(upload.id)}
                            disabled={busy} aria-label={`Remove ${upload.file.name}`}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <div className="mt-2 space-y-0.5">
                          <p className="truncate text-xs font-medium">
                            {upload.file.name}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {formatFileSize(upload.file.size)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Duplicate handling */}
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1.5 block">
                If duplicates found
              </label>
              <Select disabled={busy} value={duplicatePolicy} onValueChange={(value) => setDuplicatePolicy(value as 'reject' | 'reuse_existing' | 'keep_both')}>
                <SelectTrigger aria-label="If duplicates are found" className="h-10 rounded-lg text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="reuse_existing">Reuse existing</SelectItem>
                  <SelectItem value="keep_both">Keep both</SelectItem>
                  <SelectItem value="reject">Reject the batch</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* Auto-add to queue */}
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                className="w-4 h-4 rounded accent-primary"
                disabled={busy} checked={autoAddToQueue}
                onChange={(event) => setAutoAddToQueue(event.target.checked)}
              />
              <div>
                <p className="text-sm font-medium">Auto-add to queue</p>
                <p className="text-xs text-muted-foreground">
                  New uploads go straight to the playback queue by default
                </p>
              </div>
            </label>

            {(validation || (uploadFailed && errorMessage)) && (
              <p role="alert" className="break-words rounded-xl bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {validation || errorMessage}
              </p>
            )}
            <Button
              className="w-full h-11 rounded-xl gap-2"
              id="btn-upload-submit"
              onClick={handleSubmitUpload}
              disabled={busy || Boolean(validation)}
            >
              <Upload className="w-4 h-4" />
              {busy ? 'Uploading…' : pendingUploads.length > 0 ? `Upload ${pendingUploads.length} file${pendingUploads.length === 1 ? '' : 's'}` : 'Choose Files'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

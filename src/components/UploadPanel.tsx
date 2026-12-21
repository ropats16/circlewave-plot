import { useState, type DragEvent } from 'react'
import { isStoragePersistent } from '../lib/storage'
import type { StoredImage } from '../lib/types'
import { BlobImage } from './BlobImage'
import { SAMPLE_ARTWORKS, type SampleArtwork } from './samples'

interface UploadPanelProps {
  recentImages: StoredImage[]
  activeImageId: string | null
  uploadError: string | null
  loadingSampleId: string | null
  onPickFileClick: () => void
  onDropFile: (file: File) => void
  onSelectImage: (image: StoredImage) => void
  onDeleteImage: (id: string) => void
  onClearAll: () => void
  onSelectSample: (sample: SampleArtwork) => void
}

function ThumbnailItem({
  image,
  active,
  onSelect,
  onDelete,
}: {
  image: StoredImage
  active: boolean
  onSelect: () => void
  onDelete: () => void
}) {
  return (
    <div
      className={`group relative rounded-lg border transition overflow-hidden bg-[#07090d] ${
        active
          ? 'border-[#3fd0c4] ring-1 ring-[#3fd0c4]/40'
          : 'border-[#202632] hover:border-[#374152]'
      }`}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? 'true' : undefined}
        title={image.name}
        className="w-full p-1.5 flex flex-col items-center gap-1 text-left cursor-pointer min-h-[44px]"
      >
        <div className="w-full aspect-square rounded bg-[#141820] overflow-hidden flex items-center justify-center">
          <BlobImage
            blob={image.thumbnail || image.blob}
            alt={image.name}
            className="w-full h-full object-contain"
            loading="lazy"
          />
        </div>
        <span className="w-full text-[10px] text-[#cfd5df] truncate px-0.5">{image.name}</span>
      </button>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onDelete()
        }}
        aria-label={`Delete ${image.name}`}
        title={`Remove ${image.name}`}
        className="group/del absolute top-0 right-0 w-11 h-11 flex items-start justify-end p-1 text-[#9aa1ad] hover:text-white cursor-pointer"
      >
        {/* 44px hit area (inside the card, so overflow can't clip it); 28px visual chip */}
        <span className="w-7 h-7 rounded-md bg-black/80 group-hover/del:bg-[#b91c1c] transition flex items-center justify-center">
        <svg className="w-3.5 h-3.5" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M6 6l8 8m0-8-8 8"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
        </span>
      </button>
    </div>
  )
}

export function UploadPanel({
  recentImages,
  activeImageId,
  uploadError,
  loadingSampleId,
  onPickFileClick,
  onDropFile,
  onSelectImage,
  onDeleteImage,
  onClearAll,
  onSelectSample,
}: UploadPanelProps) {
  const [isDragOver, setIsDragOver] = useState(false)
  const persistent = isStoragePersistent()

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    if (!isDragOver) setIsDragOver(true)
  }

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOver(false)
    }
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setIsDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (file) onDropFile(file)
  }

  return (
    <div className="flex flex-col gap-3.5 pt-2">
      {/* Dropzone + Picker */}
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`rounded-xl border border-dashed p-3 transition ${
          isDragOver
            ? 'border-[#3fd0c4] bg-[#3fd0c4]/10'
            : 'border-[#272e3b] bg-[#07090d] hover:border-[#3a4456]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[#e6e9ef]">Drop, paste, or choose an image</p>
            <p className="text-[11px] text-[#8a909b] mt-0.5">
              PNG, JPG, WebP, SVG · up to 20 MB
            </p>
          </div>
          <button
            type="button"
            onClick={onPickFileClick}
            className="shrink-0 min-h-[44px] px-3.5 rounded-lg bg-[#141923] border border-[#2a3241] hover:border-[#3fd0c4]/60 text-xs font-medium text-[#3fd0c4] transition cursor-pointer"
          >
            Choose file
          </button>
        </div>
      </div>

      {uploadError && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/40 bg-red-950/35 px-3 py-2 text-xs text-red-200"
        >
          {uploadError}
        </div>
      )}

      {/* Samples strip */}
      <div>
        <div className="text-[11px] uppercase tracking-[0.1em] text-[#8a909b] mb-2">
          Sample line art
        </div>
        <div className="grid grid-cols-3 gap-2">
          {SAMPLE_ARTWORKS.map((sample) => {
            const busy = loadingSampleId === sample.id
            return (
              <button
                key={sample.id}
                type="button"
                disabled={loadingSampleId !== null}
                onClick={() => onSelectSample(sample)}
                className="min-h-[44px] p-1.5 rounded-lg border border-[#1f2530] bg-[#07090d] hover:border-[#e0b34a]/55 transition flex items-center gap-2 text-left cursor-pointer disabled:opacity-50"
              >
                <div className="w-8 h-8 rounded bg-[#f4f5f7] p-0.5 shrink-0 flex items-center justify-center overflow-hidden">
                  <img src={sample.url} alt="" aria-hidden="true" className="w-full h-full object-contain" />
                </div>
                <span className="text-xs text-[#e4e7ee] truncate">{busy ? '…' : sample.name}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Recent images strip */}
      <div>
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="text-[11px] uppercase tracking-[0.1em] text-[#8a909b]">
            Recent ({recentImages.length})
          </span>
          {recentImages.length > 0 && (
            <button
              type="button"
              onClick={onClearAll}
              className="min-h-[44px] px-3 text-[11px] text-[#8a909b] hover:text-red-300 transition cursor-pointer"
            >
              Clear all
            </button>
          )}
        </div>

        {recentImages.length === 0 ? (
          <p className="text-xs text-[#6f7684] py-2">
            No saved images yet. Uploaded images appear here for quick reload.
          </p>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-3 gap-2">
            {recentImages.map((img) => (
              <ThumbnailItem
                key={img.id}
                image={img}
                active={img.id === activeImageId}
                onSelect={() => onSelectImage(img)}
                onDelete={() => onDeleteImage(img.id)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Local-only privacy reassurance */}
      <p className="text-[11px] text-[#7c8390] flex items-center gap-1.5 pt-1 border-t border-[#161a22]">
        <svg className="w-3.5 h-3.5 text-[#3fd0c4] shrink-0" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path
            d="M6 9V6.5a4 4 0 1 1 8 0V9m-8 0h8a1.5 1.5 0 0 1 1.5 1.5v5A1.5 1.5 0 0 1 14 17H6a1.5 1.5 0 0 1-1.5-1.5v-5A1.5 1.5 0 0 1 6 9Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span>
          Stored only in your browser.
          {!persistent && ' (Private mode: in-memory session storage active.)'}
        </span>
      </p>
    </div>
  )
}

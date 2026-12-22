import { useEffect, useRef } from 'react'
import type { StoredImage } from '../lib/types'
import { BlobImage } from './BlobImage'
import { SAMPLES, type Sample } from './samples'

interface PicturesProps {
  activeId: string | null
  /** The user's picture to offer next to the samples, if any. */
  own: StoredImage | null
  onAdd: () => void
  onSelectSample: (sample: Sample) => void
  onSelect: (image: StoredImage) => void
}

export function Pictures({ activeId, own, onAdd, onSelectSample, onSelect }: PicturesProps) {
  const row = useRef<HTMLDivElement | null>(null)

  // On phones the row scrolls sideways: bring the current picture into view.
  useEffect(() => {
    const active = row.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!row.current || !active) return
    const [left, right] = [active.offsetLeft, active.offsetLeft + active.offsetWidth]
    const { scrollLeft, clientWidth } = row.current
    if (left < scrollLeft || right > scrollLeft + clientWidth) row.current.scrollLeft = left - (clientWidth - active.offsetWidth) / 2
  }, [activeId])

  return (
    <div ref={row} className="pictures" role="group" aria-label="Pictures">
      <button type="button" className="tile" aria-label="Add picture" title="Add picture" onClick={onAdd}>
        <span aria-hidden="true">+</span>
      </button>
      {own && (
        <button type="button" className="tile own" aria-pressed={own.id === activeId} aria-label={own.name} title={own.name} onClick={() => onSelect(own)}>
          <BlobImage blob={own.thumbnail} alt="" />
        </button>
      )}
      {SAMPLES.map((s) => (
        <button key={s.id} type="button" className="tile sample" aria-pressed={s.id === activeId} aria-label={s.name} title={s.name} onClick={() => onSelectSample(s)}>
          <img src={s.tile} alt="" />
        </button>
      ))}
    </div>
  )
}

interface SavedPicturesProps {
  images: StoredImage[]
  activeId: string | null
  onSelect: (image: StoredImage) => void
  onDelete: (image: StoredImage) => void
}

/** Every picture the user has added, to open or delete. */
export function SavedPictures({ images, activeId, onSelect, onDelete }: SavedPicturesProps) {
  return (
    <ul className="saved">
      {images.map((image) => (
        <li key={image.id}>
          <button type="button" className="option" aria-pressed={image.id === activeId} onClick={() => onSelect(image)}>
            <BlobImage blob={image.thumbnail} alt="" loading="lazy" />
            <span className="truncate">{image.name}</span>
          </button>
          <button type="button" className="delete" aria-label={`Delete ${image.name}`} onClick={() => onDelete(image)}>
            Delete
          </button>
        </li>
      ))}
    </ul>
  )
}

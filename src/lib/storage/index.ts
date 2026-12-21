import { createStore, del, get, set, type UseStore } from 'idb-keyval'
import type { AppSettings, StoredImage } from '../types'
import { sanitizeSettings } from './helpers'

const IMAGES_KEY = 'cw:images:v1'
const SETTINGS_KEY = 'cw:settings:v1'
const MAX_STORED_IMAGES = 20
const THUMBNAIL_MAX_PX = 180

let idbStore: UseStore | null = null
let useMemoryFallback = false
/** True once a real IndexedDB failed mid-session: persisted data may still exist. */
let degraded = false

// In-memory fallback used when IndexedDB is unavailable (e.g., private browsing or Node tests).
let memoryImages: StoredImage[] = []
let memorySettings: AppSettings | null = null

/** Some browsers (privacy modes, sandboxed iframes) throw on merely reading `indexedDB`. */
function hasIndexedDB(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null
  } catch {
    return false
  }
}

/** Error thrown when a destructive change could not be persisted. */
export class StorageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StorageError'
  }
}

// Serialize every read-modify-write so concurrent saves/deletes can't drop entries.
let mutationQueue: Promise<unknown> = Promise.resolve()
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = mutationQueue.then(fn, fn)
  mutationQueue = run.catch(() => undefined)
  return run
}

function getStore(): UseStore | null {
  if (useMemoryFallback) return null
  if (!hasIndexedDB()) {
    useMemoryFallback = true // storage simply unavailable: memory-only session
    return null
  }
  if (!idbStore) {
    try {
      idbStore = createStore('circlewave-db', 'circlewave-kv')
    } catch {
      useMemoryFallback = true
      degraded = true
      return null
    }
  }
  return idbStore
}

export function isStoragePersistent(): boolean {
  return !useMemoryFallback && hasIndexedDB()
}

/** Reset internal in-memory state (useful for tests). */
export function _resetMemoryStorageForTests(): void {
  degraded = false
  memoryImages = []
  memorySettings = null
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `img-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/** Generate a small square-bounded thumbnail Blob in the browser; falls back to source blob. */
async function createThumbnail(blob: Blob): Promise<Blob> {
  // Small SVGs are already tiny and crisp as-is.
  if (blob.type === 'image/svg+xml' && blob.size < 64 * 1024) {
    return blob
  }
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return blob
  }

  let objectUrl: string | null = null
  try {
    let sourceWidth = 0
    let sourceHeight = 0
    let drawSource: CanvasImageSource | null = null
    let bitmapToClose: ImageBitmap | null = null

    if (typeof createImageBitmap === 'function' && blob.type !== 'image/svg+xml') {
      try {
        const bitmap = await createImageBitmap(blob)
        bitmapToClose = bitmap
        sourceWidth = bitmap.width
        sourceHeight = bitmap.height
        drawSource = bitmap
      } catch {
        // Fallback to HTMLImageElement below
      }
    }

    if (!drawSource) {
      objectUrl = URL.createObjectURL(blob)
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image()
        el.onload = () => resolve(el)
        el.onerror = () => reject(new Error('Failed to decode thumbnail image'))
        el.src = objectUrl!
      })
      sourceWidth = img.naturalWidth || img.width || THUMBNAIL_MAX_PX
      sourceHeight = img.naturalHeight || img.height || THUMBNAIL_MAX_PX
      drawSource = img
    }

    const scale = Math.min(1, THUMBNAIL_MAX_PX / Math.max(sourceWidth, sourceHeight, 1))
    const w = Math.max(1, Math.round(sourceWidth * scale))
    const h = Math.max(1, Math.round(sourceHeight * scale))

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmapToClose?.close()
      return blob
    }
    ctx.drawImage(drawSource, 0, 0, w, h)
    bitmapToClose?.close()

    const thumb = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/webp', 0.8)
    })
    return thumb ?? blob
  } catch {
    return blob
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl)
    }
  }
}

function assertDestructiveSafe(): void {
  if (degraded) {
    throw new StorageError('Browser storage stopped responding — your images may still be saved. Reload the page and try again.')
  }
}

async function readImagesFromStore(strict = false): Promise<StoredImage[]> {
  const store = getStore()
  if (!store) {
    if (strict) assertDestructiveSafe()
    return [...memoryImages]
  }
  try {
    const stored = await get<StoredImage[]>(IMAGES_KEY, store)
    if (!Array.isArray(stored)) return []
    const valid = stored.filter(
      (item): item is StoredImage =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        typeof item.createdAt === 'number' &&
        item.blob instanceof Blob,
    )
    memoryImages = valid
    return [...valid]
  } catch {
    useMemoryFallback = true
    degraded = true
    if (strict) assertDestructiveSafe()
    return [...memoryImages]
  }
}

/** Persist the list. `strict` (deletes): throw if the persistent write fails,
 *  so the UI never claims a private image is gone while it still exists. */
async function writeImagesToStore(images: StoredImage[], strict = false): Promise<void> {
  const sorted = [...images]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_STORED_IMAGES)
  memoryImages = sorted

  const store = getStore()
  if (!store) return
  try {
    await set(IMAGES_KEY, sorted, store)
  } catch {
    if (strict) {
      throw new StorageError('Could not delete from browser storage. Please try again.')
    }
    // Retry with fewer entries if quota exceeded, then fall back to memory.
    try {
      await set(IMAGES_KEY, sorted.slice(0, 5), store)
    } catch {
      useMemoryFallback = true
      degraded = true
    }
  }
}

/** Save an uploaded image (blob + generated thumbnail) locally in IndexedDB. */
export async function saveImage(file: File | Blob, nameOverride?: string): Promise<StoredImage> {
  const name =
    nameOverride ??
    (file instanceof File && file.name ? file.name : `image-${Date.now()}.png`)

  const thumbnail = await createThumbnail(file)
  const record: StoredImage = {
    id: generateId(),
    name,
    createdAt: Date.now(),
    blob: file,
    thumbnail,
  }

  await serialized(async () => {
    const existing = await readImagesFromStore()
    await writeImagesToStore([record, ...existing])
  })
  return record
}

/** List locally stored recent images, newest first. */
export async function listImages(): Promise<StoredImage[]> {
  const items = await readImagesFromStore()
  return items.sort((a, b) => b.createdAt - a.createdAt)
}

/** Delete a single stored image by ID. */
export async function deleteImage(id: string): Promise<void> {
  await serialized(async () => {
    const existing = await readImagesFromStore(true)
    const filtered = existing.filter((item) => item.id !== id)
    await writeImagesToStore(filtered, true)
  })
}

/** Remove all locally stored images. */
export async function clearImages(): Promise<void> {
  await serialized(async () => {
    const store = getStore()
    if (!store) assertDestructiveSafe()
    if (store) {
      try {
        await del(IMAGES_KEY, store)
      } catch {
        throw new StorageError('Could not clear browser storage. Please try again.')
      }
    }
    memoryImages = []
  })
}

/** Load persisted AppSettings from IndexedDB (or memory fallback). */
export async function loadSettings(): Promise<AppSettings | null> {
  const store = getStore()
  if (!store) return memorySettings ? sanitizeSettings(memorySettings) : null
  try {
    const raw = await get<unknown>(SETTINGS_KEY, store)
    if (!raw) return null
    const clean = sanitizeSettings(raw)
    memorySettings = clean
    return clean
  } catch {
    useMemoryFallback = true
    degraded = true
    return memorySettings ? sanitizeSettings(memorySettings) : null
  }
}

/** Persist AppSettings to IndexedDB (or memory fallback). */
export async function saveSettings(settings: AppSettings): Promise<void> {
  const clean = sanitizeSettings(settings)
  memorySettings = clean
  const store = getStore()
  if (!store) return
  try {
    await set(SETTINGS_KEY, clean, store)
  } catch {
    useMemoryFallback = true
    degraded = true
  }
}

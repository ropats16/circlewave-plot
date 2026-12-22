import type { TraceFn, TraceOptions, TraceResult } from '../types'
import { TraceError } from './pipeline'
import { decodeError, inspectSource, relabel } from './source'
import { traceSvgVector } from './vector'
import type { TraceWorkerRequest, TraceWorkerResponse } from './worker'

export { TraceError } from './pipeline'
export { checkPicture } from './source'

/** Far beyond the slowest phone: something is stuck. */
const TIMEOUT_MS = 60_000

let nextRequestId = 1

function createAbortError(): DOMException {
  return new DOMException('Trace aborted', 'AbortError')
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
}

/**
 * Trace an uploaded image Blob into a single normalized closed PointPath
 * plus a content-cropped grayscale ghost ImageBitmap. SVGs are sampled
 * directly as vector geometry on the main thread, falling back to raster
 * tracing in a module Web Worker if no vector geometry is found or parsing fails.
 */
export const trace: TraceFn = async (image, options, signal, onProgress) => {
  if (signal?.aborted) throw createAbortError()

  const { type } = await inspectSource(image)
  if (signal?.aborted) throw createAbortError()
  const source = relabel(image, type)

  if (type === 'svg') {
    try {
      return await traceSvgVector(source, options, signal, onProgress)
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) throw createAbortError()
      // Fall back to rasterize-and-trace when SVG has no vector geometry or fails
    }
    const pixels = await rasterize(source, 2 * options.maxSize, true)
    if (signal?.aborted) throw createAbortError()
    return traceInWorker(pixels, options, signal, onProgress)
  }

  try {
    return await traceInWorker(source, options, signal, onProgress)
  } catch (err) {
    if (!(err instanceof TraceError && err.problem === 'decode')) throw err
  }
  // Some browsers read a format in <img> but not in a worker.
  let pixels: Blob
  try {
    pixels = await rasterize(source, options.maxSize, false)
  } catch {
    throw decodeError(type)
  }
  if (signal?.aborted) throw createAbortError()
  return traceInWorker(pixels, options, signal, onProgress)
}

/** Draw a picture through <img> and return it as PNG, `side` px long; never enlarged unless vector. */
async function rasterize(blob: Blob, side: number, vector: boolean): Promise<Blob> {
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    await img.decode()
    const w0 = img.naturalWidth || 1024
    const h0 = img.naturalHeight || 1024
    const scale = side / Math.max(w0, h0)
    const k = vector ? scale : Math.min(1, scale)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w0 * k))
    canvas.height = Math.max(1, Math.round(h0 * k))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw decodeError('unknown')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!png) throw decodeError('unknown')
    return png
  } catch {
    throw decodeError('unknown')
  } finally {
    URL.revokeObjectURL(url)
  }
}

const traceInWorker = (
  image: Blob,
  options: TraceOptions,
  signal?: AbortSignal,
  onProgress?: (p: number, stage: string) => void,
): Promise<TraceResult> => {
  if (signal?.aborted) {
    return Promise.reject(createAbortError())
  }
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return Promise.reject(
      new Error('This browser is too old to trace images (needs OffscreenCanvas). Please update to Safari 16.4+ or a current Chrome/Firefox.'),
    )
  }

  return new Promise<TraceResult>((resolve, reject) => {
    const id = nextRequestId++
    let settled = false
    let worker: Worker | null = null
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      reject(new TraceError('Tracing took too long.', [], 'timeout'))
    }, TIMEOUT_MS)

    const cleanup = (): void => {
      clearTimeout(timer)
      if (signal) {
        signal.removeEventListener('abort', onAbort)
      }
      if (worker) {
        worker.onmessage = null
        worker.onerror = null
        worker.onmessageerror = null
        worker.terminate()
        worker = null
      }
    }

    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(createAbortError())
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    try {
      worker = new Worker(new URL('./worker.ts', import.meta.url), {
        type: 'module',
      })
    } catch (err) {
      settled = true
      cleanup()
      reject(err instanceof Error ? err : new Error('Failed to start trace worker'))
      return
    }

    worker.onmessage = (ev: MessageEvent<TraceWorkerResponse>) => {
      const msg = ev.data
      if (!msg || msg.id !== id) return

      if (settled) {
        if (msg.type === 'result') {
          try {
            msg.result.ghost.close()
          } catch {
            // ignore
          }
        }
        return
      }

      if (msg.type === 'progress') {
        onProgress?.(msg.p, msg.stage)
        return
      }

      if (msg.type === 'result') {
        settled = true
        cleanup()
        resolve(msg.result)
        return
      }

      if (msg.type === 'error') {
        settled = true
        cleanup()
        reject(
          msg.warnings
            ? new TraceError(msg.message, msg.warnings, msg.problem)
            : new Error(msg.message),
        )
      }
    }

    worker.onerror = (ev: ErrorEvent) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(ev.message || 'Trace worker error'))
    }

    worker.onmessageerror = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error('Trace worker message deserialization failed'))
    }

    const request: TraceWorkerRequest = { id, image, options }
    try {
      worker.postMessage(request)
    } catch (err) {
      settled = true
      cleanup()
      reject(err instanceof Error ? err : new Error('Failed to post trace request'))
    }
  })
}

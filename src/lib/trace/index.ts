import type { TraceFn, TraceOptions, TraceResult } from '../types'
import { TraceError } from './pipeline'
import { traceSvgVector } from './vector'
import type { TraceWorkerRequest, TraceWorkerResponse } from './worker'

export { TraceError } from './pipeline'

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

  if (await isSvg(image)) {
    if (signal?.aborted) throw createAbortError()
    try {
      return await traceSvgVector(image, options, signal, onProgress)
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) throw createAbortError()
      // Fall back to rasterize-and-trace when SVG has no vector geometry or fails
    }
    const source = await rasterizeSvg(image, options.maxSize)
    if (signal?.aborted) throw createAbortError()
    return traceInWorker(source, options, signal, onProgress)
  }

  return traceInWorker(image, options, signal, onProgress)
}

async function isSvg(blob: Blob): Promise<boolean> {
  if (blob.type.includes('svg')) return true
  if (blob.type && blob.type !== 'text/xml' && blob.type !== 'application/xml' && blob.type !== 'text/plain') return false
  const head = await blob.slice(0, 512).text()
  return /<svg[\s>]/i.test(head)
}

/** Rasterize SVG to PNG at longest side = 2 * maxSize (crisp after downscale), on white. */
async function rasterizeSvg(blob: Blob, maxSize: number): Promise<Blob> {
  const url = URL.createObjectURL(blob.type.includes('svg') ? blob : new Blob([blob], { type: 'image/svg+xml' }))
  try {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    await img.decode()
    const w0 = img.naturalWidth || 1024
    const h0 = img.naturalHeight || 1024
    const scale = (2 * maxSize) / Math.max(w0, h0)
    const w = Math.max(1, Math.round(w0 * scale))
    const h = Math.max(1, Math.round(h0 * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('The source image could not be decoded.')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The source image could not be decoded.'))), 'image/png'),
    )
  } catch (err) {
    throw err instanceof Error && err.message.includes('decoded') ? err : new Error('The source image could not be decoded.')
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

    const cleanup = (): void => {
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
            ? new TraceError(msg.message, msg.warnings)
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

import type { TraceFn, TraceOptions, TraceResult } from '../types'
import { TraceError } from './pipeline'
import type { TraceWorkerRequest, TraceWorkerResponse } from './worker'

export { TraceError } from './pipeline'

let nextRequestId = 1

function createAbortError(): DOMException {
  return new DOMException('Trace aborted', 'AbortError')
}

/**
 * Trace an uploaded image Blob into a single normalized closed PointPath
 * plus a content-cropped grayscale ghost ImageBitmap, running off the UI
 * thread inside a module Web Worker.
 */
export const trace: TraceFn = (
  image: Blob,
  options: TraceOptions,
  signal?: AbortSignal,
  onProgress?: (p: number, stage: string) => void,
): Promise<TraceResult> => {
  if (signal?.aborted) {
    return Promise.reject(createAbortError())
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

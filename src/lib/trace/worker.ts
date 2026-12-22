import type { TraceOptions, TraceResult, TraceWarning } from '../types'
import { TraceError, traceGrayscale, type TraceProblem } from './pipeline'
import { elongation } from './photo'
import { flattenAlpha, rgbaToGrayscale } from './preprocess'

export interface TraceWorkerRequest {
  id: number
  image: Blob
  options: TraceOptions
}

export type TraceWorkerResponse =
  | { type: 'progress'; id: number; p: number; stage: string }
  | { type: 'result'; id: number; result: TraceResult }
  | { type: 'error'; id: number; message: string; warnings?: TraceWarning[]; problem?: TraceProblem }

interface WorkerScope {
  onmessage: ((ev: MessageEvent<TraceWorkerRequest>) => void) | null
  postMessage(message: TraceWorkerResponse, transfer?: Transferable[]): void
}

const workerSelf = globalThis as unknown as WorkerScope

function postProgress(id: number, p: number, stage: string): void {
  workerSelf.postMessage({ type: 'progress', id, p, stage })
}

async function decodeWithOrientation(image: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(image, { imageOrientation: 'from-image' })
  } catch {
    try {
      return await createImageBitmap(image)
    } catch {
      throw new TraceError('The source image could not be decoded.', [], 'decode')
    }
  }
}

async function handleTrace(req: TraceWorkerRequest): Promise<void> {
  const { id, image, options } = req
  let bitmap: ImageBitmap | null = null

  try {
    postProgress(id, 0.05, 'decode')
    bitmap = await decodeWithOrientation(image)

    const maxSize = Math.max(16, Math.round(options.maxSize || 1600))
    const srcW = bitmap.width
    const srcH = bitmap.height
    if (srcW <= 0 || srcH <= 0) {
      throw new TraceError('Decoded image has zero dimensions.', ['empty'])
    }

    const longest = Math.max(srcW, srcH)
    // A panorama or tall screenshot keeps some thickness.
    const limit = maxSize * elongation(srcW, srcH)
    const scale = longest > limit ? limit / longest : 1
    const w = Math.max(1, Math.round(srcW * scale))
    const h = Math.max(1, Math.round(srcH * scale))

    const canvas = new OffscreenCanvas(w, h)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) {
      throw new Error('Could not acquire 2D context on OffscreenCanvas.')
    }

    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, w, h)
    bitmap.close()
    bitmap = null

    const imgData = ctx.getImageData(0, 0, w, h)
    flattenAlpha(imgData.data)
    const gray = rgbaToGrayscale(imgData.data, w, h)

    const pure = traceGrayscale(gray, w, h, options, (p, stage) => {
      postProgress(id, p, stage)
    }, imgData.data)

    postProgress(id, 0.96, 'ghost')
    const { minX, minY, maxX, maxY } = pure.box
    const cropW = Math.max(1, maxX - minX)
    const cropH = Math.max(1, maxY - minY)
    const ghostRgba = new Uint8ClampedArray(cropW * cropH * 4)

    for (let y = 0; y < cropH; y++) {
      const srcRow = (minY + y) * w + minX
      const dstRow = y * cropW * 4
      for (let x = 0; x < cropW; x++) {
        const g = gray[srcRow + x]
        const o = dstRow + (x << 2)
        ghostRgba[o] = g
        ghostRgba[o + 1] = g
        ghostRgba[o + 2] = g
        ghostRgba[o + 3] = 255
      }
    }

    const ghostImageData = new ImageData(ghostRgba, cropW, cropH)
    const ghost = await createImageBitmap(ghostImageData)

    const result: TraceResult = {
      path: pure.path,
      ghost,
      aspect: pure.aspect,
      mode: pure.mode,
      autoInverted: pure.autoInverted,
      contourCount: pure.contourCount,
      connectorLengthRatio: pure.connectorLengthRatio,
      warnings: pure.warnings,
    }

    postProgress(id, 1, 'done')
    workerSelf.postMessage(
      { type: 'result', id, result },
      [result.path.xy.buffer, ghost],
    )
  } catch (err) {
    if (bitmap) {
      try {
        bitmap.close()
      } catch {
        // ignore close errors
      }
    }
    const message =
      err instanceof Error ? err.message : 'Unexpected error while tracing image.'
    const warnings = err instanceof TraceError ? err.warnings : undefined
    const problem = err instanceof TraceError ? err.problem : undefined
    workerSelf.postMessage({ type: 'error', id, message, warnings, problem })
  }
}

workerSelf.onmessage = (ev: MessageEvent<TraceWorkerRequest>) => {
  void handleTrace(ev.data)
}

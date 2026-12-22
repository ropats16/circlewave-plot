/**
 * Turns a trace into everything playback needs, off the main thread. One worker
 * per task, terminated when it ends or `signal` aborts, so an abandoned image
 * stops costing CPU and memory at once.
 */
import type { PreparedScene } from '../render/prepare'
import type { AnalyzeTask, Analysis, RoundsTask, Task, TaskResult } from './tasks'
import { runTask } from './tasks'
import type { WorkerReply } from './worker'

export type { Analysis } from './tasks'

function run<T extends Task>(
  task: T,
  transfer: Transferable[],
  signal?: AbortSignal,
  onProgress?: (p: number) => void,
): Promise<TaskResult<T>> {
  return new Promise((resolve, reject) => {
    const aborted = (): DOMException => new DOMException('Preparation aborted', 'AbortError')
    if (signal?.aborted) return reject(aborted())
    if (typeof Worker === 'undefined') return resolve(runTask(task, onProgress))

    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    const finish = (settle: () => void): void => {
      signal?.removeEventListener('abort', onAbort)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      worker.terminate()
      settle()
    }
    const onAbort = (): void => finish(() => reject(aborted()))
    signal?.addEventListener('abort', onAbort, { once: true })
    worker.onmessage = (ev: MessageEvent<WorkerReply>) => {
      const reply = ev.data
      if (reply.type === 'progress') onProgress?.(reply.p)
      else if (reply.type === 'result') finish(() => resolve(reply.result as TaskResult<T>))
      else finish(() => reject(new Error(reply.message)))
    }
    worker.onerror = (ev) => finish(() => reject(new Error(ev.message || 'Preparation worker failed')))
    worker.onmessageerror = () => finish(() => reject(new Error('Preparation worker reply could not be read')))
    try {
      worker.postMessage(task, transfer)
    } catch (err) {
      finish(() => reject(err instanceof Error ? err : new Error(String(err))))
    }
  })
}

/** Spectrum, auto schedule and tinted ghost. Takes over `path` and `ghost`. */
export function analyzeTrace(input: Omit<AnalyzeTask, 'type'>, signal?: AbortSignal): Promise<Analysis> {
  const transfer: Transferable[] = [input.path.xy.buffer as ArrayBuffer]
  if (input.ghost) transfer.push(input.ghost)
  return run({ type: 'analyze', ...input }, transfer, signal)
}

/** Every round's path and arms, and chain placement for every canvas shape. */
export function prepareRounds(
  input: Omit<RoundsTask, 'type'>,
  signal?: AbortSignal,
  onProgress?: (p: number) => void,
): Promise<PreparedScene> {
  return run({ type: 'rounds', ...input }, [], signal, onProgress)
}

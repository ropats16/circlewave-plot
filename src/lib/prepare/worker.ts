import type { Task, TaskResult } from './tasks'
import { runTask, transferables } from './tasks'

export type WorkerReply =
  | { type: 'progress'; p: number }
  | { type: 'result'; result: TaskResult<Task> }
  | { type: 'error'; message: string }

const scope = globalThis as unknown as {
  onmessage: ((ev: MessageEvent<Task>) => void) | null
  postMessage(message: WorkerReply, transfer?: Transferable[]): void
}

scope.onmessage = (ev) => {
  try {
    const result = runTask(ev.data, (p) => scope.postMessage({ type: 'progress', p }))
    scope.postMessage({ type: 'result', result }, transferables(result))
  } catch (err) {
    scope.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}

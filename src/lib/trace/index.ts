import type { TraceFn } from '../types'

/** OWNER: trace issue. Image -> closed path, in a Web Worker. */
export const trace: TraceFn = async () => {
  throw new Error('trace: not implemented')
}

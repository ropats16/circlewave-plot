/** The two preparation steps. Run in `worker.ts`; inline where workers are missing. */
import { analyze, errorCurve, harmonicsNeeded } from '../fourier'
import { ghostMask } from '../render/ghost'
import { prepareScene } from '../render/prepare'
import type { PreparedScene } from '../render/prepare'
import { autoLadder } from '../timeline'
import type { PointPath, Spectrum } from '../types'

export interface AnalyzeTask {
  type: 'analyze'
  path: PointPath
  /** Consumed: closed or returned as is. */
  ghost: ImageBitmap | null
}

export interface Analysis {
  spectrum: Spectrum
  /** Harmonics after which the curve is indistinguishable from the trace. */
  autoK: number
  /** Rounds of the auto schedule. */
  autoKs: number[]
  ghost: ImageBitmap | null
  ghostIsMask: boolean
}

export interface RoundsTask {
  type: 'rounds'
  spectrum: Spectrum
  harmonics: number[]
  aspect: number
  maxArms: number
}

export type Task = AnalyzeTask | RoundsTask
export type TaskResult<T extends Task> = T extends AnalyzeTask ? Analysis : PreparedScene

function runAnalyze({ path, ghost }: AnalyzeTask): Analysis {
  const spectrum = analyze(path)
  const curve = errorCurve(spectrum)
  const autoK = harmonicsNeeded(spectrum, undefined, curve)
  const result: Analysis = { spectrum, autoK, autoKs: autoLadder(curve, autoK), ghost, ghostIsMask: false }
  const mask = ghost && ghostMask(ghost)
  if (ghost && mask && 'transferToImageBitmap' in mask) {
    result.ghost = mask.transferToImageBitmap()
    result.ghostIsMask = true
    ghost.close()
  }
  return result
}

export function runTask<T extends Task>(task: T, onProgress?: (p: number) => void): TaskResult<T> {
  const t: Task = task
  const result =
    t.type === 'analyze' ? runAnalyze(t) : prepareScene(t.spectrum, t.harmonics, t.aspect, t.maxArms, onProgress)
  return result as TaskResult<T>
}

/** Buffers of a result that can be moved instead of copied. */
export function transferables(result: Analysis | PreparedScene): Transferable[] {
  if ('spectrum' in result) {
    const { ax, bx, ay, by } = result.spectrum
    const list: Transferable[] = [ax.buffer, bx.buffer, ay.buffer, by.buffer] as ArrayBuffer[]
    if (result.ghost) list.push(result.ghost)
    return list
  }
  const paths = [...result.rounds.map((r) => r.path), result.placementInput.ink]
  return [...new Set(paths.map((p) => p.xy.buffer as ArrayBuffer))]
}

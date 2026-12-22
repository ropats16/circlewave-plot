/** The two preparation steps. Run in `worker.ts`; inline where workers are missing. */
import { analyze, errorCurve, harmonicsNeeded } from '../fourier'
import { tintGhost } from '../render/ghost'
import { prepareScene } from '../render/prepare'
import type { PreparedScene } from '../render/prepare'
import { autoLadder } from '../timeline'
import type { PointPath, Spectrum } from '../types'

export interface AnalyzeTask {
  type: 'analyze'
  path: PointPath
  /** Consumed: closed or returned as is. */
  ghost: ImageBitmap | null
  ghostColor: string
}

export interface Analysis {
  spectrum: Spectrum
  /** Harmonics after which the curve is indistinguishable from the trace. */
  autoK: number
  /** Rounds of the auto schedule. */
  autoKs: number[]
  ghost: ImageBitmap | null
  ghostTinted: boolean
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

function runAnalyze({ path, ghost, ghostColor }: AnalyzeTask): Analysis {
  const spectrum = analyze(path)
  const curve = errorCurve(spectrum)
  const autoK = harmonicsNeeded(spectrum, undefined, curve)
  const result: Analysis = { spectrum, autoK, autoKs: autoLadder(curve, autoK), ghost, ghostTinted: false }
  const tinted = ghost && tintGhost(ghost, ghostColor)
  if (ghost && tinted && 'transferToImageBitmap' in tinted) {
    result.ghost = tinted.transferToImageBitmap()
    result.ghostTinted = true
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

import type { LookId } from '../../types'
import { blueprint } from './blueprint'
import { floral } from './floral'
import { glow } from './glow'
import { graph } from './graph'
import type { Look } from './look'

export type { Look, Machine, Stage } from './look'

export const LOOKS: Record<LookId, Look> = { glow, floral, graph, blueprint }

const FONT_TIMEOUT_MS = 3000

/**
 * Wait for the look's font: a canvas silently draws in a fallback font while it
 * is still loading. Resolves regardless after a few seconds.
 */
export async function loadLookFont(look: LookId): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return
  const { font } = LOOKS[look]
  const loaded = Promise.all([600, 500].map((w) => document.fonts.load(`${w} 20px ${font}`)))
  await Promise.race([loaded.catch(() => undefined), new Promise((r) => setTimeout(r, FONT_TIMEOUT_MS))])
}

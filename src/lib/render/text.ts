/** The few words on the video: how many circles, the equation, and the watermark. */
import type { Scene } from '../types'
import { equationLine } from './equation'
import type { RenderLayout } from './layout'
import { formatCount, textMargin } from './layout'
import type { Look } from './looks'
import type { PreparedRound } from './prepare'
import type { Canvas2DContext } from './surface'

/** Width of the drawing in the equation's own units. */
const EQUATION_WIDTH = 100
const EQUATION_OPACITY = 0.38
/** Sizes below are px at 1080. */
const EQUATION_PX = 23
const EQUATION_LEADING = 31
/** Longest line on a wide canvas: more would read as a paragraph. */
const EQUATION_MAX = 1150
/** Room kept for the stacked count and watermark. */
const STACK_WIDTH = 330

type DrawText = (ctx: Canvas2DContext, layout: RenderLayout, count: number, round: PreparedRound, watermark: string | null) => void

export function createText(scene: Pick<Scene, 'showEquation'>, look: Look): DrawText {
  // The equation changes once a round: measuring it every frame would be waste.
  let lines: string[] = []
  let shown: PreparedRound | null = null
  let shownWidth = 0

  function drawEquation(ctx: Canvas2DContext, layout: RenderLayout, round: PreparedRound, base: number): void {
    const { width, unit } = layout
    const k = unit / 1080
    const row = look.textAt === 'row'
    const x = (row ? 84 : 76) * k
    ctx.textAlign = 'left'
    ctx.font = `500 ${EQUATION_PX * k}px ${look.font}`
    if (shown !== round || shownWidth !== width) {
      const room = Math.min(EQUATION_MAX * k, width - 2 * x - (row ? 0 : STACK_WIDTH * k))
      const scale = EQUATION_WIDTH / layout.normWidth
      const fits = (line: string): boolean => ctx.measureText(line).width <= room
      lines = [equationLine('x', round.xArms, round.kEff, scale, fits), equationLine('y', round.yArms, round.kEff, scale, fits)]
      shown = round
      shownWidth = width
    }
    // Above the count, or level with the stacked words on the other side.
    const last = base + (row ? -62 : 14) * k
    ctx.save()
    ctx.globalAlpha = EQUATION_OPACITY
    ctx.fillText(lines[0], x, last - EQUATION_LEADING * k)
    ctx.fillText(lines[1], x, last)
    ctx.restore()
  }

  return (ctx, layout, count, round, watermark) => {
    const { width, height, unit } = layout
    const k = unit / 1080
    const big = `600 ${54 * k}px ${look.font}`
    const small = `500 ${34 * k}px ${look.font}`
    const mark = `500 ${30 * k}px ${look.font}`
    const number = formatCount(count)
    const word = count === 1 ? 'circle' : 'circles'
    const base = height - textMargin(layout)

    ctx.save()
    ctx.fillStyle = look.text
    ctx.textBaseline = 'alphabetic'
    if (scene.showEquation) drawEquation(ctx, layout, round, base)
    if (look.textAt === 'row') {
      ctx.textAlign = 'left'
      ctx.font = big
      ctx.fillText(number, 84 * k, base)
      const x = 98 * k + ctx.measureText(number).width
      ctx.font = small
      ctx.fillText(word, x, base)
    } else {
      ctx.textAlign = 'right'
      ctx.font = small
      ctx.fillText(word, width - 76 * k, base - 42 * k)
      const x = width - 90 * k - ctx.measureText(word).width
      ctx.font = big
      ctx.fillText(number, x, base - 42 * k)
    }
    const text = watermark?.trim()
    if (text) {
      ctx.textAlign = 'right'
      ctx.font = mark
      if (look.textAt === 'row') ctx.fillText(text, width - 84 * k, base)
      else ctx.fillText(text, width - 76 * k, base + 14 * k)
    }
    ctx.restore()
  }
}

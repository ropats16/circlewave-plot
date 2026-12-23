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
const SIDE = 84
const EQUATION_PX = 26
const EQUATION_LEADING = 38
/** Longest line on a wide canvas: more would read as a paragraph. */
const EQUATION_MAX = 1150

type DrawText = (ctx: Canvas2DContext, layout: RenderLayout, count: number, round: PreparedRound, watermark: string | null) => void

export function createText(scene: Pick<Scene, 'showEquation'>, look: Look): DrawText {
  // The equation changes once a round: measuring it every frame would be waste.
  let lines: string[] = []
  let shown: PreparedRound | null = null
  let shownWidth = 0

  function drawEquation(ctx: Canvas2DContext, layout: RenderLayout, round: PreparedRound): void {
    const { width, unit } = layout
    const k = unit / 1080
    const x = SIDE * k
    ctx.textAlign = 'left'
    ctx.font = `500 ${EQUATION_PX * k}px ${look.font}`
    if (shown !== round || shownWidth !== width) {
      const room = Math.min(EQUATION_MAX * k, width * (look.equationWidth ?? 1) - (look.equationWidth ? 0 : 2 * x))
      const scale = EQUATION_WIDTH / layout.normWidth
      const fits = (line: string): boolean => ctx.measureText(line).width <= room
      lines = [equationLine('x', round.xArms, round.kEff, scale, fits), equationLine('y', round.yArms, round.kEff, scale, fits)]
      shown = round
      shownWidth = width
    }
    const first = textMargin(layout) + 0.7 * EQUATION_PX * k // its letters' tops on the margin
    ctx.save()
    ctx.globalAlpha = EQUATION_OPACITY
    ctx.fillText(lines[0], x, first)
    ctx.fillText(lines[1], x, first + EQUATION_LEADING * k)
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
    if (scene.showEquation) drawEquation(ctx, layout, round)
    ctx.textAlign = 'left'
    ctx.font = big
    ctx.fillText(number, SIDE * k, base)
    const x = (SIDE + 14) * k + ctx.measureText(number).width
    ctx.font = small
    ctx.fillText(word, x, base)
    const text = watermark?.trim()
    if (text) {
      ctx.textAlign = 'right'
      ctx.font = mark
      ctx.fillText(text, width - SIDE * k, base)
    }
    ctx.restore()
  }
}

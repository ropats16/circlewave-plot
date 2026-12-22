/** The few words on the video: how many circles, and the watermark. */
import type { RenderLayout } from './layout'
import { formatCount, textMargin } from './layout'
import type { Look } from './looks'
import type { Canvas2DContext } from './surface'

export function drawText(ctx: Canvas2DContext, layout: RenderLayout, look: Look, count: number, watermark: string | null): void {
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

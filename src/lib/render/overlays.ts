/**
 * Canvas overlay drawing helpers: equations, HARMONICS counter, round counter,
 * end card typography, and mandatory export watermark.
 */

import type { Theme } from '../types'
import type { RenderLayout } from './layout'
import { formatCount } from './layout'

export type Canvas2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

const SERIF_FONT = 'Georgia, "Times New Roman", Times, serif'
const SANS_FONT = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'

const X_EQ_TEXT = 'x(t) = a\u2080 + \u03A3 a\u2096 cos(2\u03C0kt) + b\u2096 sin(2\u03C0kt)'
const Y_EQ_TEXT = 'y(t) = c\u2080 + \u03A3 c\u2096 cos(2\u03C0kt) + d\u2096 sin(2\u03C0kt)'

function fitFontSize(
  ctx: Canvas2DContext,
  text: string,
  maxWidth: number,
  desiredSize: number,
  minSize: number,
  fontTemplate: (size: number) => string,
): number {
  let size = desiredSize
  ctx.font = fontTemplate(size)
  const measured = ctx.measureText(text).width
  if (measured > maxWidth && measured > 0) {
    size = Math.max(minSize, Math.floor((size * maxWidth) / measured))
  }
  return size
}

/**
 * Draw the Fourier series equations either in the top-left (during rounds)
 * or bottom-center above the watermark (during the end card).
 */
export function drawEquations(
  ctx: Canvas2DContext,
  layout: RenderLayout,
  theme: Theme,
  k: number,
  placement: 'top-left' | 'bottom-center',
  alpha = 1,
): void {
  if (alpha <= 0) return

  const { width, height, unit, padX, padTop, padBottom } = layout
  const maxWidth = placement === 'top-left' ? width - padX * 2 : width - padX * 2
  const desiredSize = Math.max(11, Math.round(unit * (placement === 'top-left' ? 0.023 : 0.021)))

  ctx.save()
  ctx.globalAlpha = alpha

  const fontSize = fitFontSize(
    ctx,
    X_EQ_TEXT,
    maxWidth,
    desiredSize,
    10,
    (s) => `400 ${s}px ${SERIF_FONT}`,
  )
  const rangeSize = Math.max(10, Math.round(fontSize * 0.82))
  const lineGap = Math.round(fontSize * 1.35)
  const rangeText = `k = 1 \u2026 ${formatCount(k)}`

  ctx.textBaseline = 'top'

  let x: number
  let y: number

  if (placement === 'top-left') {
    ctx.textAlign = 'left'
    x = padX
    y = padTop
  } else {
    ctx.textAlign = 'center'
    x = width * 0.5
    const blockHeight = lineGap * 2 + rangeSize
    const watermarkReserve = Math.max(24, unit * 0.052)
    y = height - padBottom - watermarkReserve - blockHeight
  }

  ctx.font = `400 ${fontSize}px ${SERIF_FONT}`
  ctx.fillStyle = theme.xChain
  ctx.fillText(X_EQ_TEXT, x, y)

  ctx.fillStyle = theme.yChain
  ctx.fillText(Y_EQ_TEXT, x, y + lineGap)

  ctx.font = `400 ${rangeSize}px ${SERIF_FONT}`
  ctx.fillStyle = theme.textMuted
  ctx.fillText(rangeText, x, y + lineGap * 2 + Math.round(fontSize * 0.08))

  ctx.restore()
}

/**
 * Draw bottom-left HARMONICS + K counter and bottom-right r / R counter.
 */
export function drawRoundHud(
  ctx: Canvas2DContext,
  layout: RenderLayout,
  theme: Theme,
  k: number,
  roundIndex: number,
  totalRounds: number,
  alpha = 1,
): void {
  if (alpha <= 0) return

  const { width, height, unit, padX, padBottom } = layout
  const watermarkReserve = Math.max(18, unit * 0.036)
  const baselineY = height - padBottom - watermarkReserve

  const labelSize = Math.max(10, Math.round(unit * 0.0155))
  const countSize = Math.max(18, Math.round(unit * 0.054))
  const roundSize = Math.max(13, Math.round(unit * 0.027))

  ctx.save()
  ctx.globalAlpha = alpha

  // Bottom-left: HARMONICS small caps + big bold K
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.font = `600 ${labelSize}px ${SANS_FONT}`
  ctx.fillStyle = theme.textMuted
  const labelY = baselineY - countSize * 0.98
  ctx.fillText('H A R M O N I C S', padX, labelY)

  ctx.font = `700 ${countSize}px ${SANS_FONT}`
  ctx.fillStyle = theme.text
  ctx.fillText(formatCount(k), padX, baselineY)

  // Bottom-right: r / R
  const currentRound = String(roundIndex + 1)
  const totalPart = ` / ${totalRounds}`
  ctx.font = `500 ${roundSize}px ${SANS_FONT}`
  const totalPartWidth = ctx.measureText(totalPart).width

  ctx.textAlign = 'right'
  ctx.fillStyle = theme.textMuted
  ctx.fillText(totalPart, width - padX, baselineY)

  ctx.font = `700 ${roundSize}px ${SANS_FONT}`
  ctx.fillStyle = theme.text
  ctx.fillText(currentRound, width - padX - totalPartWidth, baselineY)

  ctx.restore()
}

/**
 * Draw the end card: subtle top/bottom scrim, big serif "{K} CIRCLES." in white,
 * "ONE EQUATION." in gold with underline, and equations moved to bottom.
 */
export function drawEndCard(
  ctx: Canvas2DContext,
  layout: RenderLayout,
  theme: Theme,
  k: number,
  showEquations: boolean,
  alpha = 1,
): void {
  if (alpha <= 0) return

  const { width, height, unit, padX, endCardTitleY } = layout
  const maxTextW = width - padX * 2

  ctx.save()
  ctx.globalAlpha = alpha

  // Subtle top scrim so headline stays crisp over any drawing
  const topScrim = ctx.createLinearGradient(0, 0, 0, Math.min(height * 0.4, endCardTitleY + unit * 0.22))
  topScrim.addColorStop(0, 'rgba(0, 0, 0, 0.72)')
  topScrim.addColorStop(0.7, 'rgba(0, 0, 0, 0.35)')
  topScrim.addColorStop(1, 'rgba(0, 0, 0, 0)')
  ctx.fillStyle = topScrim
  ctx.fillRect(0, 0, width, Math.min(height * 0.4, endCardTitleY + unit * 0.22))

  // Subtle bottom scrim behind bottom equations
  const bottomScrimH = Math.min(height * 0.26, unit * 0.28)
  const bottomScrim = ctx.createLinearGradient(0, height - bottomScrimH, 0, height)
  bottomScrim.addColorStop(0, 'rgba(0, 0, 0, 0)')
  bottomScrim.addColorStop(0.45, 'rgba(0, 0, 0, 0.45)')
  bottomScrim.addColorStop(1, 'rgba(0, 0, 0, 0.78)')
  ctx.fillStyle = bottomScrim
  ctx.fillRect(0, height - bottomScrimH, width, bottomScrimH)

  const line1 = `${formatCount(k)} ${Math.round(k) === 1 ? 'CIRCLE' : 'CIRCLES'}.`
  const line2 = 'ONE EQUATION.'

  const size1 = fitFontSize(
    ctx,
    line1,
    maxTextW,
    Math.max(20, Math.round(unit * 0.062)),
    14,
    (s) => `700 ${s}px ${SERIF_FONT}`,
  )
  const size2 = fitFontSize(
    ctx,
    line2,
    maxTextW,
    Math.max(18, Math.round(unit * 0.052)),
    12,
    (s) => `700 ${s}px ${SERIF_FONT}`,
  )

  const cx = width * 0.5
  const line2Y = endCardTitleY + Math.round(size1 * 1.18)

  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  // "{K} CIRCLES." in white serif
  ctx.font = `700 ${size1}px ${SERIF_FONT}`
  ctx.fillStyle = theme.text
  ctx.fillText(line1, cx, endCardTitleY)

  // "ONE EQUATION." in gold serif + gold underline
  ctx.font = `700 ${size2}px ${SERIF_FONT}`
  ctx.fillStyle = theme.trace
  ctx.fillText(line2, cx, line2Y)

  const line2Width = ctx.measureText(line2).width
  const underlineY = line2Y + size2 * 0.56
  const underlineThickness = Math.max(2, unit * 0.003)

  ctx.strokeStyle = theme.trace
  ctx.lineWidth = underlineThickness
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(cx - line2Width * 0.5, underlineY)
  ctx.lineTo(cx + line2Width * 0.5, underlineY)
  ctx.stroke()

  ctx.restore()

  if (showEquations) {
    drawEquations(ctx, layout, theme, k, 'bottom-center', alpha)
  }
}

/**
 * Draw translucent watermark at bottom-center on every frame when non-empty.
 */
export function drawWatermark(
  ctx: Canvas2DContext,
  layout: RenderLayout,
  watermarkText: string | null,
): void {
  const trimmed = watermarkText?.trim()
  if (!trimmed) return

  const { width, height, unit } = layout
  const fontSize = Math.max(11, Math.round(unit * 0.017))
  const y = height - Math.max(8, Math.round(unit * 0.018))

  ctx.save()
  ctx.font = `500 ${fontSize}px ${SANS_FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'bottom'
  ctx.shadowColor = 'rgba(0, 0, 0, 0.7)'
  ctx.shadowBlur = Math.max(2, unit * 0.004)
  ctx.fillStyle = 'rgba(255, 255, 255, 0.48)'
  ctx.fillText(trimmed, width * 0.5, y)
  ctx.restore()
}

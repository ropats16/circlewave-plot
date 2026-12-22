import { useEffect, useRef } from 'react'
import { LOOKS } from '../lib/render'
import type { AspectPreset, LookId } from '../lib/types'
import { Petals } from './Petals'

const MAX_DPR = 1.5
const RESIZE_DELAY_MS = 120

/** The look's backdrop behind the whole app, repainted only when the window changes. */
export function PageBackground({ look, aspect }: { look: LookId; aspect: AspectPreset }) {
  const ref = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const paint = () => {
      const canvas = ref.current
      const ctx = canvas?.getContext('2d')
      if (!canvas || !ctx) return
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      const k = Math.min(window.devicePixelRatio || 1, MAX_DPR)
      canvas.width = Math.round(w * k)
      canvas.height = Math.round(h * k)
      ctx.scale(k, k)
      const video = document.querySelector('[data-stage]')?.getBoundingClientRect()
      const focus = video
        ? { x: video.x + video.width / 2, y: video.y + window.scrollY + video.height / 2 }
        : { x: w / 2, y: h / 2 }
      const h1 = document.querySelector('h1')
      const words = document.createRange()
      if (h1) words.selectNodeContents(h1)
      const title = h1 ? words.getBoundingClientRect() : null
      LOOKS[look].page(ctx, w, h, focus, title && title.x > w / 2 ? w - title.right : undefined)
    }
    paint()
    let timer = 0
    const onResize = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(paint, RESIZE_DELAY_MS)
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', onResize)
    }
  }, [look, aspect])

  return (
    <>
      <canvas ref={ref} className="page-background" aria-hidden="true" />
      {look === 'sakura' && <Petals />}
    </>
  )
}

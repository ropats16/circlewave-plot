export type Canvas2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
export type OffscreenSurface = OffscreenCanvas | HTMLCanvasElement
export function createSurface(width: number, height: number): OffscreenSurface | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height)
  }
  if (typeof document !== 'undefined') {
    const el = document.createElement('canvas')
    el.width = width
    el.height = height
    return el
  }
  return null
}

export function get2DContext(surface: OffscreenSurface | null, options?: CanvasRenderingContext2DSettings): Canvas2DContext | null {
  if (!surface) return null
  return surface.getContext('2d', options) as Canvas2DContext | null
}

export function releaseSurface(surface: OffscreenSurface | null): void {
  if (!surface) return
  surface.width = 0
  surface.height = 0
}

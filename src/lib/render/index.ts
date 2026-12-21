import type { Renderer, Scene } from '../types'

/** OWNER: render+export issue. */
export function createRenderer(_scene: Scene): Renderer {
  throw new Error('render.createRenderer: not implemented')
}

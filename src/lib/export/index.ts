import type { ExportResult, ExportSettings, Scene } from '../types'

/** OWNER: render+export issue. Watermark must be burned into every frame. */
export async function exportVideo(
  _scene: Scene,
  _settings: ExportSettings,
  _signal?: AbortSignal,
  _onProgress?: (p: number) => void,
): Promise<ExportResult> {
  throw new Error('export.exportVideo: not implemented')
}

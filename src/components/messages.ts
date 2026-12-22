import { TraceError } from '../lib/trace'

/** A pipeline error in words that help; the technical one goes to the console. */
export function pictureError(err: unknown): string {
  console.error(err)
  const message = err instanceof Error ? err.message : ''
  if (err instanceof TraceError && err.warnings.includes('empty')) {
    return 'We could not find any lines in this picture. “Drawing looks wrong?” may help, or try another picture.'
  }
  if (/decod/i.test(message)) return 'This picture could not be opened. Try saving it as a PNG or JPG first.'
  return 'Something went wrong with this picture. Try again, or pick another one.'
}

/** What tracing needs from the browser. */
export function canDraw(): boolean {
  return typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined'
}

export function canSaveVideo(): boolean {
  return typeof VideoEncoder !== 'undefined' || typeof MediaRecorder !== 'undefined'
}

import { TraceError } from '../lib/trace'

const PROBLEMS: Record<NonNullable<TraceError['problem']>, string> = {
  empty: 'We could not find any lines in this picture. “Drawing looks wrong?” may help, or try another picture.',
  decode: 'This picture could not be opened. It may be damaged. Try saving it as a PNG or JPG first.',
  heic: 'This is an iPhone photo (HEIC), and this browser cannot open those. Save it as a JPG first, or use Safari.',
  'too-large': 'This picture is too large to draw here. Save a smaller copy and try that.',
  timeout: 'This picture took too long to draw. Try a simpler or smaller one.',
}

/** A pipeline error in words that help; the technical one goes to the console. */
export function pictureError(err: unknown): string {
  console.error(err)
  if (err instanceof TraceError && err.problem) return PROBLEMS[err.problem]
  return 'Something went wrong with this picture. Try again, or pick another one.'
}

/** What tracing needs from the browser. */
export function canDraw(): boolean {
  return typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined'
}

export function canSaveVideo(): boolean {
  return typeof VideoEncoder !== 'undefined' || typeof MediaRecorder !== 'undefined'
}

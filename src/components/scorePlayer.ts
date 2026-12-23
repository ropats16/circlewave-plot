/** Fade that hides the click of starting or stopping mid-note. */
const FADE_SECONDS = 0.06
/** How far sound and picture may drift apart before the sound is moved. */
const MAX_DRIFT_SECONDS = 0.15

/** Plays a drawing's soundtrack in step with the playback clock. */
export class ScorePlayer {
  private playing: { source: AudioBufferSourceNode; gain: GainNode; buffer: AudioBuffer; zero: number } | null = null
  private readonly ctx: AudioContext

  constructor(ctx: AudioContext) {
    this.ctx = ctx
  }

  /** Call on every frame: starts the track at `seconds`, or moves it there after a jump. */
  sync(buffer: AudioBuffer, seconds: number): void {
    const { ctx, playing } = this
    if (ctx.state !== 'running' || seconds >= buffer.duration) return
    const now = ctx.currentTime
    if (playing?.buffer === buffer && Math.abs(now - playing.zero - seconds) < MAX_DRIFT_SECONDS) return
    this.stop()
    const source = ctx.createBufferSource()
    const gain = ctx.createGain()
    source.buffer = buffer
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(1, now + FADE_SECONDS)
    source.connect(gain).connect(ctx.destination)
    source.start(now, seconds)
    this.playing = { source, gain, buffer, zero: now - seconds }
  }

  stop(): void {
    if (!this.playing) return
    const { source, gain } = this.playing
    this.playing = null
    const now = this.ctx.currentTime
    gain.gain.cancelScheduledValues(now)
    gain.gain.setTargetAtTime(0, now, FADE_SECONDS / 3)
    source.stop(now + FADE_SECONDS * 2)
  }
}

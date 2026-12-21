/**
 * Bell chime synthesis for round-completion audio (both offline export via
 * OfflineAudioContext and live preview via playChime).
 */

import { chimeTimes, totalDuration } from '../timeline'
import type { Timeline } from '../types'

export interface ChimePartial {
  /** Partial frequency in Hz. */
  freq: number
  /** Peak amplitude (sum of gains stays safely < 0.8 to prevent clipping). */
  gain: number
  /** Exponential decay time in seconds. */
  decay: number
}

/**
 * Warm crystalline bell partials based on A5 (880 Hz) with harmonic + subtle bell shimmer.
 */
export const CHIME_PARTIALS: readonly ChimePartial[] = [
  { freq: 880, gain: 0.34, decay: 1.15 },
  { freq: 1760, gain: 0.17, decay: 0.68 },
  { freq: 2637.02, gain: 0.09, decay: 0.42 },
  { freq: 3520, gain: 0.05, decay: 0.25 },
  { freq: 4840, gain: 0.025, decay: 0.14 },
]

export const CHIME_ATTACK_SECONDS = 0.004
export const CHIME_TAIL_SECONDS = 1.25

/**
 * Return the chime timestamps from `chimeTimes(timeline)` that fall strictly
 * within the timeline's total duration `[0, totalDuration)`.
 */
export function getChimeTimesInBounds(timeline: Timeline): number[] {
  const duration = totalDuration(timeline)
  if (duration <= 0) return []
  return chimeTimes(timeline).filter((t) => Number.isFinite(t) && t >= 0 && t < duration)
}

/**
 * Schedule one bell chime at `atTime` (in AudioContext seconds) on any BaseAudioContext
 * (works identically for live AudioContext and OfflineAudioContext).
 */
export function scheduleChime(
  ctx: BaseAudioContext,
  destination: AudioNode,
  atTime: number,
  gainScale = 1,
): void {
  const start = Math.max(0, atTime)
  const attackEnd = start + CHIME_ATTACK_SECONDS

  for (let i = 0; i < CHIME_PARTIALS.length; i++) {
    const partial = CHIME_PARTIALS[i]
    const peak = Math.max(0.0002, partial.gain * gainScale)
    const stopTime = attackEnd + partial.decay + 0.04

    const osc = ctx.createOscillator()
    const env = ctx.createGain()

    osc.type = 'sine'
    osc.frequency.setValueAtTime(partial.freq, start)

    env.gain.setValueAtTime(0.0001, start)
    env.gain.linearRampToValueAtTime(peak, attackEnd)
    env.gain.exponentialRampToValueAtTime(0.0001, attackEnd + partial.decay)
    env.gain.linearRampToValueAtTime(0, stopTime)

    osc.connect(env)
    env.connect(destination)

    osc.onended = () => {
      osc.disconnect()
      env.disconnect()
    }

    osc.start(start)
    osc.stop(stopTime + 0.01)
  }
}

/**
 * Play a single round-completion chime immediately for live preview playback.
 */
export function playChime(ctx: AudioContext): void {
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {})
  }
  scheduleChime(ctx, ctx.destination, ctx.currentTime + 0.005, 0.85)
}

type OfflineAudioContextCtor = new (
  numberOfChannels: number,
  length: number,
  sampleRate: number,
) => OfflineAudioContext

function getOfflineAudioContextCtor(): OfflineAudioContextCtor | null {
  const g = globalThis as typeof globalThis & {
    webkitOfflineAudioContext?: OfflineAudioContextCtor
  }
  return g.OfflineAudioContext ?? g.webkitOfflineAudioContext ?? null
}

/**
 * Synthesize the complete (mono by default) audio track for a timeline with chimes placed
 * at every `chimeTimes(timeline)` timestamp via OfflineAudioContext.
 */
export async function renderChimeTrack(
  timeline: Timeline,
  sampleRate = 48000,
  channels = 1,
): Promise<AudioBuffer> {
  const Ctor = getOfflineAudioContextCtor()
  if (!Ctor) {
    throw new Error('OfflineAudioContext is not available in this environment')
  }

  const duration = Math.max(0.1, totalDuration(timeline))
  const totalSamples = Math.max(1, Math.ceil(duration * sampleRate))
  const offlineCtx = new Ctor(channels, totalSamples, sampleRate)

  const master = offlineCtx.createGain()
  master.gain.value = 0.85
  master.connect(offlineCtx.destination)

  const times = getChimeTimesInBounds(timeline)
  for (let i = 0; i < times.length; i++) {
    scheduleChime(offlineCtx, master, times[i], 1)
  }

  return await offlineCtx.startRendering()
}

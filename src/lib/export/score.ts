/**
 * The soundtrack: soft electric piano chords and marimba notes fitted to the
 * drawing's rounds. A new chord marks each finished round, the notes between
 * them get a little busier as detail builds, and the last chord rings out over
 * the finished drawing. Preview and saved video play the same rendered track.
 */

import { roundsEnd, totalDuration } from '../timeline'
import type { Timeline } from '../types'

export interface Note {
  voice: 'piano' | 'marimba'
  /** Seconds from the start. */
  at: number
  /** MIDI note number. */
  pitch: number
  gain: number
  /** Time constant of the exponential decay, seconds. */
  decay: number
  /** -1 (left) to 1 (right). */
  pan: number
}

const SAMPLE_RATE = 48000
/** Every note has faded out by the time constant times this. */
const RING = 4.5
const FADE_OUT_SECONDS = 0.8
const MASTER_GAIN = 2.2

/** Chords in D major, low to high. They repeat until the last round. */
const CHORDS = [
  [50, 57, 61, 66],
  [47, 54, 57, 62],
  [43, 50, 59, 66],
  [45, 52, 59, 64],
]
const FINAL_CHORD = [50, 57, 62, 66, 69]
/** Marimba notes, D major pentatonic: any of them suits any of the chords. */
const SCALE = [62, 64, 66, 69, 71, 74, 76, 78, 81]
/** Steps through SCALE, relative to where a round starts. */
const TUNE = [0, 2, 1, 3, 2, 4, 3, 1]
const BEAT_SECONDS = 0.55

/** All notes for a timeline. */
export function scoreNotes(timeline: Timeline): Note[] {
  const notes: Note[] = []
  const chord = (at: number, pitches: number[], gain: number, decay: number) =>
    pitches.forEach((pitch, i) =>
      notes.push({ voice: 'piano', at: at + i * 0.03, pitch, gain, decay, pan: i % 2 ? -0.28 : 0.28 }),
    )

  const rounds = timeline.roundSeconds.length
  if (rounds === 0) return notes
  let start = 0
  timeline.roundSeconds.forEach((seconds, r) => {
    const build = rounds > 1 ? r / (rounds - 1) : 1
    // The last round takes the chord that leads home.
    chord(start, CHORDS[r === rounds - 1 ? CHORDS.length - 1 : r % (CHORDS.length - 1)], 0.06, 1.7)
    const beats = Math.max(2, Math.round(seconds / BEAT_SECONDS))
    const base = Math.round(build * (SCALE.length - 5))
    for (let b = 1; b < beats; b++) {
      // Every other beat at first, then most of them.
      if (b % 2 === 0 && (build < 0.4 || b % 4 === 0)) continue
      const pitch = SCALE[base + TUNE[(b + r) % TUNE.length]]
      notes.push({
        voice: 'marimba',
        at: start + (b * seconds) / beats,
        pitch,
        gain: 0.075,
        decay: 0.7,
        pan: b % 4 < 2 ? 0.3 : -0.3,
      })
    }
    start += seconds
  })

  const end = roundsEnd(timeline)
  chord(end, FINAL_CHORD, 0.065, 2.2)
  notes.push({ voice: 'marimba', at: end, pitch: 74, gain: 0.09, decay: 1.6, pan: -0.15 })
  notes.push({ voice: 'marimba', at: end + BEAT_SECONDS, pitch: 81, gain: 0.05, decay: 1.6, pan: 0.2 })

  const total = totalDuration(timeline)
  return notes.filter((n) => n.at < total)
}

const hertz = (pitch: number): number => 440 * 2 ** ((pitch - 69) / 12)

/** Fast but click-free start, then an exponential decay. */
function envelope(param: AudioParam, at: number, peak: number, attack: number, decay: number): void {
  param.setValueAtTime(0, at)
  param.linearRampToValueAtTime(peak, at + attack)
  param.setTargetAtTime(0, at + attack, decay)
}

function sine(ctx: BaseAudioContext, freq: number, at: number, seconds: number): OscillatorNode {
  const osc = ctx.createOscillator()
  osc.frequency.value = freq
  osc.start(at)
  osc.stop(at + seconds)
  return osc
}

function playNote(ctx: BaseAudioContext, out: AudioNode, note: Note): void {
  const freq = hertz(note.pitch)
  const pan = ctx.createStereoPanner()
  pan.pan.value = note.pan
  pan.connect(out)
  const partial = (ratio: number, peak: number, attack: number, decay: number): OscillatorNode => {
    const osc = sine(ctx, freq * ratio, note.at, attack + decay * RING)
    const gain = ctx.createGain()
    envelope(gain.gain, note.at, peak, attack, decay)
    osc.connect(gain).connect(pan)
    return osc
  }
  if (note.voice === 'piano') {
    const tone = partial(1, note.gain, 0.014, note.decay)
    // Frequency modulation that fades: a soft bright start, then a pure tone.
    const mod = sine(ctx, freq, note.at, note.decay * RING)
    const depth = ctx.createGain()
    envelope(depth.gain, note.at, freq * 1.1, 0.014, 0.31)
    mod.connect(depth).connect(tone.frequency)
  } else {
    partial(1, note.gain, 0.007, note.decay)
    partial(4, note.gain * 0.2, 0.007, note.decay * 0.22)
  }
}

/** Impulse response of a small warm room: decaying noise that loses its highs. */
function room(ctx: BaseAudioContext): AudioBuffer {
  const seconds = 1.9
  const buffer = ctx.createBuffer(2, Math.ceil(seconds * ctx.sampleRate), ctx.sampleRate)
  let seed = 7
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c)
    let low = 0
    for (let i = 0; i < data.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const t = i / data.length
      low += (seed / 2147483648 - 1 - low) * (0.32 - 0.26 * t)
      data[i] = low * Math.min(1, i / 480) * (1 - t) * Math.exp(-4.5 * t)
    }
  }
  return buffer
}

async function render(timeline: Timeline): Promise<AudioBuffer> {
  const total = Math.max(0.1, totalDuration(timeline))
  const ctx = new OfflineAudioContext(2, Math.ceil(total * SAMPLE_RATE), SAMPLE_RATE)
  const master = ctx.createGain()
  master.gain.setValueAtTime(MASTER_GAIN, 0)
  master.gain.setValueAtTime(MASTER_GAIN, Math.max(0, total - FADE_OUT_SECONDS))
  master.gain.linearRampToValueAtTime(0, total)
  master.connect(ctx.destination)

  const dry = ctx.createGain()
  dry.connect(master)
  const reverb = ctx.createConvolver()
  reverb.buffer = room(ctx)
  const wet = ctx.createGain()
  wet.gain.value = 0.35
  dry.connect(reverb).connect(wet).connect(master)

  for (const note of scoreNotes(timeline)) playNote(ctx, dry, note)
  return ctx.startRendering()
}

const rendered = new WeakMap<Timeline, Promise<AudioBuffer>>()

/** The soundtrack for a timeline, exactly as long as it. Rendered once, off the main thread. */
export function renderScore(timeline: Timeline): Promise<AudioBuffer> {
  let track = rendered.get(timeline)
  if (!track) {
    track = render(timeline)
    rendered.set(timeline, track)
    track.catch(() => rendered.delete(timeline))
  }
  return track
}

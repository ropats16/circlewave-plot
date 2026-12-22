import { useSyncExternalStore } from 'react'

/** Playback position, kept outside React state: it changes every frame, and only
 *  the few components that show it should re-render. */
export interface PlaybackClock {
  /** Exact position in seconds. */
  get: () => number
  set: (seconds: number) => void
  subscribe: (listener: () => void) => () => void
}

export function createPlaybackClock(): PlaybackClock {
  let time = 0
  const listeners = new Set<() => void>()
  return {
    get: () => time,
    set: (seconds) => {
      time = seconds
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** The scrubber's step: finer updates would not move it. */
export const CLOCK_STEP = 0.05

/** Position rounded to `CLOCK_STEP`; re-renders the caller at most 20 times a second. */
export function usePlaybackTime(clock: PlaybackClock): number {
  return useSyncExternalStore(clock.subscribe, () => Math.round(clock.get() / CLOCK_STEP) * CLOCK_STEP)
}

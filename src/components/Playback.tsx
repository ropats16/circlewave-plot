import type { CSSProperties } from 'react'
import { formatTime } from '../lib/storage/helpers'
import { usePlaybackTime, type PlaybackClock } from './playbackClock'

interface PlaybackProps {
  duration: number
  clock: PlaybackClock
  isPlaying: boolean
  disabled: boolean
  onTogglePlay: () => void
  onSeek: (seconds: number) => void
}

export function Playback({ duration, clock, isPlaying, disabled, onTogglePlay, onSeek }: PlaybackProps) {
  const time = Math.min(duration, usePlaybackTime(clock))
  return (
    <div className="playback">
      <button type="button" onClick={onTogglePlay} disabled={disabled}>
        {isPlaying ? 'Pause' : 'Play'}
      </button>
      <input
        type="range"
        aria-label="Position in the video"
        aria-valuetext={`${formatTime(time)} of ${formatTime(duration)}`}
        min={0}
        max={duration}
        step={0.05}
        value={time}
        disabled={disabled}
        onChange={(e) => onSeek(Number(e.target.value))}
        style={{ '--fill': duration > 0 ? time / duration : 0 } as CSSProperties}
      />
    </div>
  )
}

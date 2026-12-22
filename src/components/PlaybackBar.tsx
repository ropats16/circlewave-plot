import type { CSSProperties } from 'react'
import { formatK, formatTime } from '../lib/storage/helpers'
import { frameAt } from '../lib/timeline'
import type { Timeline } from '../lib/types'
import { usePlaybackTime, type PlaybackClock } from './playbackClock'

interface PlaybackBarProps {
  timeline: Timeline
  duration: number
  clock: PlaybackClock
  isPlaying: boolean
  disabled: boolean
  onTogglePlay: () => void
  onRestart: () => void
  onSeek: (seconds: number) => void
}

export function PlaybackBar({
  timeline,
  duration,
  clock,
  isPlaying,
  disabled,
  onTogglePlay,
  onRestart,
  onSeek,
}: PlaybackBarProps) {
  const currentTime = Math.min(duration, usePlaybackTime(clock))
  const frameInfo = frameAt(timeline, currentTime)
  const fillPct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0
  const totalRounds = timeline.harmonics.length

  return (
    <div className="w-full rounded-xl border border-[#1d222b] bg-[#0b0d11]/95 px-3 sm:px-4 py-3 flex flex-col gap-2">
      {/* Top row: transport buttons + current K readout + time */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onTogglePlay}
            disabled={disabled}
            aria-label={isPlaying ? 'Pause animation (Space)' : 'Play animation (Space)'}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            className="min-w-[44px] min-h-[44px] px-3.5 rounded-lg bg-[#3fd0c4] text-[#040607] font-medium text-sm inline-flex items-center justify-center gap-1.5 hover:bg-[#5ce0d4] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          >
            {isPlaying ? (
              <>
                <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                  <rect x="4.5" y="3.5" width="3.8" height="13" rx="1" />
                  <rect x="11.7" y="3.5" width="3.8" height="13" rx="1" />
                </svg>
                <span className="hidden xs:inline sm:inline">Pause</span>
              </>
            ) : (
              <>
                <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                  <path d="M5.5 3.8a.9.9 0 0 1 1.35-.78l9.8 6.2a.9.9 0 0 1 0 1.56l-9.8 6.2A.9.9 0 0 1 5.5 16.2V3.8Z" />
                </svg>
                <span className="hidden xs:inline sm:inline">Play</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onRestart}
            disabled={disabled}
            aria-label="Restart animation"
            title="Restart (R)"
            className="min-w-[44px] min-h-[44px] px-2.5 rounded-lg border border-[#242a35] bg-[#10141b] text-[#d5dbe4] hover:border-[#3fd0c4]/50 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition inline-flex items-center justify-center cursor-pointer"
          >
            <svg className="w-4 h-4" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M4.5 10a5.5 5.5 0 1 0 1.4-3.68M4.5 4v3h3"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </div>

        {/* Harmonic K + Round telemetry */}
        <div className="flex items-center gap-3 sm:gap-4">
          <div className="text-right">
            <div className="text-[10px] tracking-[0.14em] uppercase text-[#8a909b] leading-none">
              Harmonics
            </div>
            <div className="font-mono text-base sm:text-lg font-semibold text-[#e0b34a] leading-tight tabular-nums">
              K = {formatK(frameInfo.k)}
            </div>
          </div>

          <div className="h-7 w-px bg-[#1f2530]" aria-hidden="true" />

          <div className="text-right">
            <div className="text-[10px] tracking-[0.14em] uppercase text-[#8a909b] leading-none">
              {frameInfo.phase === 'endcard' ? 'End Card' : 'Round'}
            </div>
            <div className="font-mono text-xs sm:text-sm text-[#e6e9ef] leading-tight tabular-nums mt-0.5">
              {frameInfo.phase === 'endcard'
                ? 'FINALE'
                : `${frameInfo.roundIndex + 1} / ${totalRounds}`}
            </div>
          </div>
        </div>
      </div>

      {/* Scrub bar with round tick marks */}
      <div className="relative flex flex-col">
        <div className="relative flex items-center">
          <input
            type="range"
            aria-label="Timeline position"
            aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}, K equals ${formatK(frameInfo.k)}`}
            min={0}
            max={duration}
            step={0.05}
            value={Math.min(duration, currentTime)}
            disabled={disabled}
            onChange={(e) => onSeek(Number(e.target.value))}
            style={{ '--slider-fill': `${fillPct}%` } as CSSProperties}
            className="lab-slider"
          />
          {/* Subtle round division ticks */}
          <div
            className="pointer-events-none absolute inset-x-[8px] top-1/2 -translate-y-1/2 h-3"
            aria-hidden="true"
          >
            {timeline.harmonics.map((kVal, idx) => {
              const startSec = idx * timeline.roundSeconds
              const leftPct = duration > 0 ? (startSec / duration) * 100 : 0
              return (
                <span
                  key={`${kVal}-${idx}`}
                  style={{ left: `${leftPct}%` }}
                  className="absolute top-1/2 -translate-y-1/2 w-px h-2 bg-white/15"
                />
              )
            })}
          </div>
        </div>

        <div className="flex items-center justify-between text-[11px] font-mono text-[#8a909b] -mt-2">
          <span className="tabular-nums">{formatTime(currentTime)}</span>
          <span className="hidden sm:inline text-[10px] text-[#6b7280] font-sans">
            Space play/pause • ←/→ seek
          </span>
          <span className="tabular-nums">{formatTime(duration)}</span>
        </div>
      </div>
    </div>
  )
}

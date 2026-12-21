import { useState, type CSSProperties } from 'react'
import {
  formatCustomSchedule,
  formatK,
  kToLogSlider,
  LOG_SLIDER_MAX,
  logSliderToK,
  parseCustomSchedule,
} from '../lib/storage/helpers'
import { autoHarmonics, clampK } from '../lib/timeline'
import type { AppSettings, AspectPreset, HarmonicSchedule, TraceMode } from '../lib/types'
import { DEFAULT_KS, MAX_K } from '../lib/types'

interface HarmonicsControlsProps {
  schedule: HarmonicSchedule
  autoK?: number | null
  roundSeconds: number
  onChangeSchedule: (schedule: HarmonicSchedule) => void
  onChangeRoundSeconds: (seconds: number) => void
}

const FIXED_K_PRESETS = [10, 50, 256, 2048, 65536]

export function HarmonicsControls({
  schedule,
  autoK = null,
  roundSeconds,
  onChangeSchedule,
  onChangeRoundSeconds,
}: HarmonicsControlsProps) {
  const [prevSchedule, setPrevSchedule] = useState(schedule)
  const [customInput, setCustomInput] = useState(() =>
    schedule.kind === 'custom'
      ? formatCustomSchedule(schedule.ks)
      : '1, 5, 25, 100, 500, 4096',
  )
  const [customError, setCustomError] = useState<string | null>(null)
  const [fixedInput, setFixedInput] = useState(() =>
    schedule.kind === 'fixed' ? String(schedule.k) : '256',
  )

  // Keep local draft synced when external settings load from IndexedDB
  if (schedule !== prevSchedule) {
    setPrevSchedule(schedule)
    if (schedule.kind === 'custom') {
      // Overwrite the draft whenever it doesn't already describe this schedule
      // (external change: hydration, reset). While typing, the draft parses to
      // the same list we just emitted, so the user's text is preserved.
      const draft = parseCustomSchedule(customInput)
      if (draft.error !== null || draft.ks.join(',') !== schedule.ks.join(',')) {
        setCustomInput(formatCustomSchedule(schedule.ks))
        setCustomError(null)
      }
    } else if (schedule.kind === 'fixed') {
      setFixedInput(String(schedule.k))
    }
  }

  const selectScheduleKind = (kind: HarmonicSchedule['kind']) => {
    if (kind === 'auto') {
      onChangeSchedule({ kind: 'auto' })
      return
    }
    if (kind === 'preset') {
      onChangeSchedule({ kind: 'preset' })
      return
    }
    if (kind === 'fixed') {
      const k = clampK(Number(fixedInput) || 256)
      setFixedInput(String(k))
      onChangeSchedule({ kind: 'fixed', k })
      return
    }
    const parsed = parseCustomSchedule(customInput)
    if (parsed.error) {
      setCustomError(parsed.error)
      onChangeSchedule({ kind: 'custom', ks: [1, 5, 25, 100, 500, 4096] })
    } else {
      setCustomError(null)
      onChangeSchedule({ kind: 'custom', ks: parsed.ks })
    }
  }

  const handleCustomTextChange = (val: string) => {
    setCustomInput(val)
    const parsed = parseCustomSchedule(val)
    setCustomError(parsed.error)
    if (!parsed.error && parsed.ks.length > 0) {
      onChangeSchedule({ kind: 'custom', ks: parsed.ks })
    }
  }

  const autoKs = autoK !== null ? autoHarmonics(autoK) : null
  const activeFixedK = schedule.kind === 'fixed' ? schedule.k : clampK(Number(fixedInput) || 256)
  const logSliderPos = kToLogSlider(activeFixedK)
  const logFillPct = (logSliderPos / LOG_SLIDER_MAX) * 100
  const roundFillPct = ((roundSeconds - 1) / (12 - 1)) * 100

  return (
    <div className="flex flex-col gap-4 pt-2">
      {/* Schedule mode segmented tabs */}
      <div>
        <span className="block text-[11px] uppercase tracking-[0.1em] text-[#8a909b] mb-2">
          Progression mode
        </span>
        <div
          role="radiogroup"
          aria-label="Harmonic schedule mode"
          className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 rounded-xl bg-[#07090d] border border-[#1d222b]"
        >
          {(
            [
              { kind: 'auto', label: 'Auto', title: 'Adaptive harmonic schedule' },
              { kind: 'preset', label: 'Reference', title: 'Reference 1 → 65,536' },
              { kind: 'custom', label: 'Custom', title: 'Custom harmonic list' },
              { kind: 'fixed', label: 'Fixed k', title: 'Single fixed harmonic count' },
            ] as const
          ).map((tab) => {
            const active = schedule.kind === tab.kind
            return (
              <button
                key={tab.kind}
                type="button"
                role="radio"
                aria-checked={active}
                title={tab.title}
                onClick={() => selectScheduleKind(tab.kind)}
                className={`min-h-[44px] px-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition cursor-pointer ${
                  active
                    ? 'bg-[#171d27] text-[#3fd0c4] border border-[#3fd0c4]/40'
                    : 'text-[#9aa1ad] hover:text-white border border-transparent'
                }`}
              >
                {tab.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Mode-specific details */}
      {schedule.kind === 'auto' && (
        <div className="rounded-xl border border-[#1a202a] bg-[#07090d] p-3">
          {autoKs ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs mb-2">
                <span className="text-[#cfd5df] font-medium">
                  Auto · {formatK(autoKs[0])} → {formatK(autoKs[autoKs.length - 1])} ({autoKs.length}{' '}
                  round{autoKs.length === 1 ? '' : 's'})
                </span>
                <span className="font-mono text-[11px] text-[#3fd0c4]">
                  K* = {formatK(autoK!)}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {autoKs.map((k) => (
                  <span
                    key={k}
                    className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#11151e] border border-[#222836] text-[#c3cad6]"
                  >
                    {formatK(k)}
                  </span>
                ))}
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#cfd5df] font-medium">Auto · adapts to image</span>
                <span className="font-mono text-[11px] text-[#3fd0c4]">8 – 65,536</span>
              </div>
              <p className="text-[11px] text-[#8a909b]">
                Stops automatically once the Fourier curve converges to sub-pixel accuracy.
              </p>
            </div>
          )}
        </div>
      )}

      {schedule.kind === 'preset' && (
        <div className="rounded-xl border border-[#1a202a] bg-[#07090d] p-3">
          <div className="flex items-center justify-between text-xs mb-2">
            <span className="text-[#cfd5df] font-medium">Reference 1 → 65,536</span>
            <span className="font-mono text-[11px] text-[#e0b34a]">{DEFAULT_KS.length} rounds</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {DEFAULT_KS.map((k) => (
              <span
                key={k}
                className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#11151e] border border-[#222836] text-[#c3cad6]"
              >
                {formatK(k)}
              </span>
            ))}
          </div>
        </div>
      )}

      {schedule.kind === 'custom' && (
        <div className="flex flex-col gap-2">
          <label htmlFor="custom-ks-input" className="text-xs text-[#cfd5df]">
            Comma-separated harmonic counts (1 – 65,536)
          </label>
          <input
            id="custom-ks-input"
            type="text"
            value={customInput}
            onChange={(e) => handleCustomTextChange(e.target.value)}
            placeholder="1, 5, 25, 100, 1024, 65536"
            aria-invalid={customError !== null}
            aria-describedby="custom-ks-help"
            className="w-full min-h-[44px] px-3 rounded-lg bg-[#07090d] border border-[#262d3b] focus:border-[#3fd0c4] text-sm font-mono text-white placeholder:text-[#5b6270]"
          />
          <p
            id="custom-ks-help"
            className={`text-[11px] ${customError ? 'text-red-300' : 'text-[#8a909b]'}`}
          >
            {customError ??
              `Sorted ascending (${schedule.ks.length} round${schedule.ks.length === 1 ? '' : 's'}).`}
          </p>
        </div>
      )}

      {schedule.kind === 'fixed' && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="fixed-k-number" className="text-xs text-[#cfd5df]">
              Single harmonic count (log scale)
            </label>
            <input
              id="fixed-k-number"
              type="number"
              min={1}
              max={MAX_K}
              value={fixedInput}
              onChange={(e) => {
                setFixedInput(e.target.value)
                const num = Number(e.target.value)
                if (Number.isFinite(num) && num >= 1) {
                  onChangeSchedule({ kind: 'fixed', k: clampK(num) })
                }
              }}
              onBlur={() => {
                const k = clampK(Number(fixedInput) || 1)
                setFixedInput(String(k))
                onChangeSchedule({ kind: 'fixed', k })
              }}
              className="w-28 min-h-[40px] px-2.5 rounded-lg bg-[#07090d] border border-[#262d3b] focus:border-[#e0b34a] font-mono text-sm text-right text-[#e0b34a]"
            />
          </div>

          <input
            type="range"
            aria-label="Fixed harmonic count (logarithmic)"
            aria-valuetext={`K equals ${formatK(activeFixedK)}`}
            min={0}
            max={LOG_SLIDER_MAX}
            step={1}
            value={logSliderPos}
            onChange={(e) => {
              const k = logSliderToK(Number(e.target.value))
              setFixedInput(String(k))
              onChangeSchedule({ kind: 'fixed', k })
            }}
            style={{ '--slider-fill': `${logFillPct}%` } as CSSProperties}
            className="lab-slider lab-slider-gold"
          />

          <div className="flex flex-wrap gap-1.5 -mt-1">
            {FIXED_K_PRESETS.map((kVal) => (
              <button
                key={kVal}
                type="button"
                onClick={() => {
                  setFixedInput(String(kVal))
                  onChangeSchedule({ kind: 'fixed', k: kVal })
                }}
                className={`min-h-[36px] px-2.5 rounded-md font-mono text-[11px] border transition cursor-pointer ${
                  activeFixedK === kVal
                    ? 'border-[#e0b34a]/60 bg-[#e0b34a]/15 text-[#e0b34a]'
                    : 'border-[#202632] bg-[#07090d] text-[#9aa1ad] hover:text-white'
                }`}
              >
                {formatK(kVal)}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Seconds per round */}
      <div className="pt-2 border-t border-[#161a22]">
        <div className="flex items-center justify-between text-xs mb-1">
          <label htmlFor="round-seconds-slider" className="text-[#cfd5df]">
            Seconds per round
          </label>
          <span className="font-mono text-[#3fd0c4] tabular-nums">{roundSeconds.toFixed(1)}s</span>
        </div>
        <input
          id="round-seconds-slider"
          type="range"
          min={1}
          max={12}
          step={0.5}
          value={roundSeconds}
          onChange={(e) => onChangeRoundSeconds(Number(e.target.value))}
          style={{ '--slider-fill': `${roundFillPct}%` } as CSSProperties}
          className="lab-slider"
        />
      </div>
    </div>
  )
}

interface TraceAppearanceControlsProps {
  settings: AppSettings
  onUpdate: (patch: Partial<AppSettings>) => void
  onUpdateTrace: (patch: Partial<AppSettings['trace']>) => void
}

function ToggleRow({
  id,
  label,
  description,
  checked,
  onChange,
}: {
  id: string
  label: string
  description: string
  checked: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <label htmlFor={id} className="min-w-0 cursor-pointer">
        <div className="text-xs font-medium text-[#e4e7ee]">{label}</div>
        <div className="text-[11px] text-[#8a909b]">{description}</div>
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className="min-w-[52px] min-h-[44px] flex items-center justify-end cursor-pointer shrink-0"
      >
        <span
          className={`w-11 h-6 rounded-full p-0.5 transition-colors flex items-center ${
            checked ? 'bg-[#3fd0c4]' : 'bg-[#232936]'
          }`}
        >
          <span
            className={`w-5 h-5 rounded-full bg-[#050608] shadow transition-transform ${
              checked ? 'translate-x-5' : 'translate-x-0'
            }`}
          />
        </span>
      </button>
    </div>
  )
}

export function TraceAppearanceControls({
  settings,
  onUpdate,
  onUpdateTrace,
}: TraceAppearanceControlsProps) {
  const thresholdFillPct = ((settings.trace.threshold - 0.05) / (0.95 - 0.05)) * 100

  return (
    <div className="flex flex-col gap-4 pt-2">
      {/* Trace mode */}
      <div>
        <span className="block text-[11px] uppercase tracking-[0.1em] text-[#8a909b] mb-2">
          Trace algorithm
        </span>
        <div
          role="radiogroup"
          aria-label="Trace mode"
          className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#07090d] border border-[#1d222b]"
        >
          {(
            [
              { value: 'auto', label: 'Auto' },
              { value: 'lineart', label: 'Line art' },
              { value: 'photo', label: 'Photo' },
            ] as { value: TraceMode; label: string }[]
          ).map((item) => {
            const active = settings.trace.mode === item.value
            return (
              <button
                key={item.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onUpdateTrace({ mode: item.value })}
                className={`min-h-[44px] rounded-lg text-xs font-medium transition cursor-pointer ${
                  active
                    ? 'bg-[#171d27] text-[#3fd0c4] border border-[#3fd0c4]/40'
                    : 'text-[#9aa1ad] hover:text-white border border-transparent'
                }`}
              >
                {item.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Threshold slider */}
      <div>
        <div className="flex items-center justify-between text-xs mb-1">
          <label htmlFor="trace-threshold-slider" className="text-[#cfd5df]">
            Edge threshold
          </label>
          <span className="font-mono text-[#3fd0c4] tabular-nums">
            {Math.round(settings.trace.threshold * 100)}%
          </span>
        </div>
        <input
          id="trace-threshold-slider"
          type="range"
          min={0.05}
          max={0.95}
          step={0.01}
          value={settings.trace.threshold}
          onChange={(e) => onUpdateTrace({ threshold: Number(e.target.value) })}
          style={{ '--slider-fill': `${thresholdFillPct}%` } as CSSProperties}
          className="lab-slider"
        />
        <div className="flex justify-between text-[10px] text-[#6e7582] -mt-2">
          <span>More detail</span>
          <span>Darker lines only</span>
        </div>
      </div>

      {/* Aspect ratio */}
      <div className="pt-2 border-t border-[#161a22]">
        <span className="block text-[11px] uppercase tracking-[0.1em] text-[#8a909b] mb-2">
          Canvas aspect
        </span>
        <div
          role="radiogroup"
          aria-label="Canvas aspect ratio"
          className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#07090d] border border-[#1d222b]"
        >
          {(
            [
              { value: '9:16', label: '9:16 Reel' },
              { value: '1:1', label: '1:1 Square' },
              { value: '16:9', label: '16:9 Wide' },
            ] as { value: AspectPreset; label: string }[]
          ).map((item) => {
            const active = settings.aspect === item.value
            return (
              <button
                key={item.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onUpdate({ aspect: item.value })}
                className={`min-h-[44px] rounded-lg text-xs font-medium transition cursor-pointer ${
                  active
                    ? 'bg-[#171d27] text-[#e0b34a] border border-[#e0b34a]/40'
                    : 'text-[#9aa1ad] hover:text-white border border-transparent'
                }`}
              >
                {item.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Switches */}
      <div className="pt-2 border-t border-[#161a22] flex flex-col divide-y divide-[#151922]">
        <ToggleRow
          id="toggle-invert"
          label="Invert light / dark"
          description="Enable for light lines on dark backgrounds"
          checked={settings.trace.invert}
          onChange={(invert) => onUpdateTrace({ invert })}
        />
        <ToggleRow
          id="toggle-ghost"
          label="Ghost reference"
          description="Show faint original image beneath the trace"
          checked={settings.showGhost}
          onChange={(showGhost) => onUpdate({ showGhost })}
        />
        <ToggleRow
          id="toggle-sound"
          label="Round chimes"
          description="Play harmonic tone as each round completes"
          checked={settings.sound}
          onChange={(sound) => onUpdate({ sound })}
        />
      </div>
    </div>
  )
}

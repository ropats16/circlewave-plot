import { stepDetail } from '../lib/storage/helpers'
import type { AppSettings, Picture, TraceWarning } from '../lib/types'

interface FixPanelProps {
  picture: Picture | null
  fix: AppSettings['trace']
  warnings: TraceWarning[]
  onChange: (fix: AppSettings['trace']) => void
}

/** Plain-language trace settings. */
export function FixPanel({ picture, fix, warnings, onChange }: FixPanelProps) {
  if (picture?.blob.type.includes('svg')) {
    return <p>This is a vector drawing, so its lines are already followed exactly. These fixes are for photos, scans and screenshots.</p>
  }
  const toggle = (label: string, on: boolean, next: Partial<AppSettings['trace']>) => (
    <button type="button" aria-pressed={on} className="option" onClick={() => onChange({ ...fix, ...next })}>
      {label}
    </button>
  )
  const detail = (label: string, step: 1 | -1) => {
    const threshold = stepDetail(fix.threshold, step)
    return (
      <button type="button" className="option" disabled={threshold === null} onClick={() => threshold !== null && onChange({ ...fix, threshold })}>
        {label}
      </button>
    )
  }
  const busy = warnings.includes('very-noisy') || warnings.includes('many-jumps')
  return (
    <>
      <p>{busy ? 'This picture has a lot of fine detail. Less detail may look cleaner.' : 'Tell us what we got wrong.'}</p>
      {toggle('It’s a photo', fix.mode === 'photo', { mode: fix.mode === 'photo' ? 'auto' : 'photo' })}
      {toggle('It’s a line drawing', fix.mode === 'lineart', { mode: fix.mode === 'lineart' ? 'auto' : 'lineart' })}
      {toggle('Light lines on a dark background', fix.invert, { invert: !fix.invert })}
      <div className="flex gap-2">
        {detail('Less detail', -1)}
        {detail('More detail', 1)}
      </div>
    </>
  )
}

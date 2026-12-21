import { useId, useState, type ReactNode } from 'react'

interface AccordionSectionProps {
  title: string
  subtitle?: string
  badge?: string
  accent?: 'teal' | 'gold' | 'neutral'
  defaultOpen?: boolean
  children: ReactNode
}

export function AccordionSection({
  title,
  subtitle,
  badge,
  accent = 'neutral',
  defaultOpen = true,
  children,
}: AccordionSectionProps) {
  const [open, setOpen] = useState(defaultOpen)
  const panelId = useId()

  const dotClass =
    accent === 'teal'
      ? 'bg-[#3fd0c4]'
      : accent === 'gold'
        ? 'bg-[#e0b34a]'
        : 'bg-[#5d6573]'

  return (
    <section className="shrink-0 rounded-xl border border-[#1d222b] bg-[#0b0d11]/95 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={panelId}
        className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#11151d] transition-colors cursor-pointer"
      >
        <div className="min-w-0 flex items-center gap-2.5">
          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-[13px] font-medium tracking-[0.06em] uppercase text-[#e6e9ef] truncate">
              {title}
            </h2>
            {subtitle && (
              <p className="text-xs text-[#8a909b] truncate mt-0.5">{subtitle}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {badge && (
            <span className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-[#141821] border border-[#232936] text-[#cfd5df]">
              {badge}
            </span>
          )}
          <svg
            className={`w-4 h-4 text-[#8a909b] transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M5 7.5L10 12.5L15 7.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      </button>

      {open && (
        <div id={panelId} className="px-4 pb-4 pt-1 border-t border-[#161a22]">
          {children}
        </div>
      )}
    </section>
  )
}

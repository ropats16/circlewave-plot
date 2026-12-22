import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

interface DisclosureProps {
  label: string
  /** `popover` floats above the page; `inline` pushes content down. */
  kind: 'popover' | 'inline'
  children: ReactNode
}

/** An underlined word that opens a small panel. Escape or a click elsewhere closes it. */
export function Disclosure({ label, kind, children }: DisclosureProps) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement | null>(null)
  const button = useRef<HTMLButtonElement | null>(null)
  const id = useId()

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      setOpen(false)
      button.current?.focus()
    }
    const onPointerDown = (e: PointerEvent) => {
      if (kind === 'popover' && !root.current?.contains(e.target as Node)) setOpen(false)
    }
    // Capture: an inner panel closes before the sheet around it.
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open, kind])

  return (
    <div ref={root} className={`disclosure ${kind}`}>
      <button ref={button} type="button" className="link" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {label}
      </button>
      <div id={id} hidden={!open} className="panel">
        {children}
      </div>
    </div>
  )
}

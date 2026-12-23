import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react'
import { Choice } from './components/Choice'
import { Disclosure } from './components/Disclosure'
import { FixPanel } from './components/FixPanel'
import { canDraw, pictureError } from './components/messages'
import { PageBackground } from './components/PageBackground'
import { Pictures, SavedPictures } from './components/Pictures'
import { Playback } from './components/Playback'
import { isSample, loadSample, SAMPLES, type Sample } from './components/samples'
import { SaveVideo } from './components/SaveVideo'
import { Stage } from './components/Stage'
import { usePipeline } from './components/usePipeline'
import { checkPicture } from './lib/trace'
import { deleteImage, listImages, loadSettings, saveImage, saveSettings } from './lib/storage'
import { ACCEPTED_INPUT_ATTR, DEFAULT_APP_SETTINGS, DEFAULT_TRACE_FIX, validateUploadFile } from './lib/storage/helpers'
import type { AppSettings, AspectPreset, LookId, Picture, StoredImage } from './lib/types'
import { CREATOR_HANDLE, CREATOR_URL, MAKER_HANDLE, MAKER_URL } from './lib/types'

const SHAPES: { value: AspectPreset; label: string }[] = [
  { value: '9:16', label: 'Reel' },
  { value: '1:1', label: 'Square' },
  { value: '16:9', label: 'Wide' },
]

const LOOK_CHOICES: { value: LookId; label: string }[] = [
  { value: 'glow', label: 'Glow' },
  { value: 'sakura', label: 'Sakura' },
  { value: 'graph', label: 'Graph' },
  { value: 'blueprint', label: 'Blueprint' },
]

/** Browser chrome color per look. */
const CHROME: Record<LookId, string> = { glow: '#000000', sakura: '#faf5f6', graph: '#f3f6f4', blueprint: '#174a8e' }

const SEEK_SECONDS = 2

const twoColumns = typeof window === 'undefined' ? null : window.matchMedia('(min-width: 900px)')

function useTwoColumns(): boolean {
  return useSyncExternalStore(
    (listener) => {
      twoColumns?.addEventListener('change', listener)
      return () => twoColumns?.removeEventListener('change', listener)
    },
    () => twoColumns?.matches ?? true,
  )
}

/** Keys that the focused control uses itself. */
function controlUses(target: EventTarget | null, code: string): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (code === 'Space') return Boolean(target.closest('button, a')) || (target instanceof HTMLInputElement && target.type === 'radio' && !target.checked)
  return target instanceof HTMLInputElement
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [images, setImages] = useState<StoredImage[]>([])
  const [picture, setPicture] = useState<Picture | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const wide = useTwoColumns()
  const fileInput = useRef<HTMLInputElement | null>(null)
  const optionsButton = useRef<HTMLButtonElement | null>(null)
  /** Latest picture asked for: a slow sample must not replace it. */
  const wanted = useRef<string | null>(null)

  const update = useCallback((patch: Partial<AppSettings>) => setSettings((s) => ({ ...(s ?? DEFAULT_APP_SETTINGS), ...patch })), [])

  /** Open a picture. Trace fixes belong to one picture, so a new one starts clean. */
  const open = useCallback(
    async (next: StoredImage | Sample) => {
      setError(null)
      wanted.current = next.id
      try {
        const loaded = 'blob' in next ? next : await loadSample(next)
        if (wanted.current !== next.id) return
        setPicture(loaded)
        setSettings((s) => {
          const now = s ?? DEFAULT_APP_SETTINGS
          return now.pictureId === next.id ? now : { ...now, pictureId: next.id, trace: DEFAULT_TRACE_FIX }
        })
      } catch (err) {
        console.error(err)
        setError('That picture could not be loaded. Check your connection, or add your own.')
      }
    },
    [],
  )

  useEffect(() => {
    let cancelled = false
    void Promise.all([loadSettings(), listImages()]).then(([saved, stored]) => {
      if (cancelled) return
      const start = saved ?? DEFAULT_APP_SETTINGS
      const last =
        stored.find((i) => i.id === start.pictureId) ??
        SAMPLES.find((s) => s.id === start.pictureId) ??
        stored[0] ??
        SAMPLES[0]
      setImages(stored)
      // Settings from before `pictureId` existed keep their fixes for the newest picture.
      setSettings(start.pictureId === null && 'blob' in last ? { ...start, pictureId: last.id } : start)
      void open(last)
    })
    return () => {
      cancelled = true
    }
  }, [open])

  useEffect(() => {
    if (settings) void saveSettings(settings)
  }, [settings])

  const { look, aspect, sound, showGhost, showEquation, trace } = settings ?? DEFAULT_APP_SETTINGS
  useEffect(() => {
    document.documentElement.dataset.look = look
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', CHROME[look])
  }, [look])

  const pipelineSettings = settings ?? DEFAULT_APP_SETTINGS
  const [supported] = useState(canDraw)
  const pipeline = usePipeline(supported ? picture : null, pipelineSettings)

  const add = useCallback(
    async (file: File) => {
      const valid = validateUploadFile(file)
      if (!valid.ok) {
        setError(valid.error)
        return
      }
      setError(null)
      const request = `add:${Date.now()}:${Math.random()}`
      wanted.current = request
      try {
        await checkPicture(file)
      } catch (err) {
        if (wanted.current === request) setError(pictureError(err))
        return
      }
      try {
        const stored = await saveImage(file)
        setImages(await listImages())
        // Whatever was picked meanwhile is what they want to see.
        if (wanted.current === request) await open(stored)
      } catch (err) {
        console.error(err)
        setError('That picture could not be added. Please try again.')
      }
    },
    [open],
  )

  const remove = async (image: StoredImage) => {
    setError(null)
    try {
      await deleteImage(image.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The picture could not be deleted.')
      return
    }
    const left = await listImages()
    setImages(left)
    if (picture?.id === image.id) void open(left[0] ?? SAMPLES[0])
  }

  const pick = () => fileInput.current?.click()
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void add(file)
  }

  // Paste or drop a picture anywhere.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'))?.getAsFile()
      if (!file) return
      e.preventDefault()
      void add(file.name && file.name !== 'image.png' ? file : new File([file], 'Pasted picture.png', { type: file.type }))
    }
    const hasFile = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes('Files'))
    const onDragOver = (e: DragEvent) => {
      if (!hasFile(e)) return
      e.preventDefault()
      setDragging(true)
    }
    const onDragLeave = (e: DragEvent) => {
      if (!e.relatedTarget) setDragging(false)
    }
    const onDrop = (e: DragEvent) => {
      if (!hasFile(e)) return
      e.preventDefault()
      setDragging(false)
      const file = e.dataTransfer?.files[0]
      if (file) void add(file)
    }
    window.addEventListener('paste', onPaste)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [add])

  // Space plays and pauses, arrows move, Escape closes the options.
  const { togglePlay, seek, clock } = pipeline
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape' && optionsOpen) {
        setOptionsOpen(false)
        optionsButton.current?.focus()
        return
      }
      if (!['Space', 'ArrowLeft', 'ArrowRight'].includes(e.code) || controlUses(e.target, e.code)) return
      e.preventDefault()
      if (e.code === 'Space') togglePlay()
      else seek(clock.get() + (e.code === 'ArrowLeft' ? -SEEK_SECONDS : SEEK_SECONDS))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [togglePlay, seek, clock, optionsOpen])

  // The preview moves to the top, above the sheet.
  useEffect(() => {
    if (optionsOpen) window.scrollTo(0, 0)
  }, [optionsOpen])

  if (!settings) return null

  const own = images.find((i) => i.id === picture?.id) ?? images[0] ?? null
  const panelKind = wide ? 'popover' : 'inline'

  const pictures = <Pictures activeId={picture?.id ?? null} own={own} onAdd={pick} onSelectSample={(s) => void open(s)} onSelect={(i) => void open(i)} />
  const problem = (
    <p role="alert" className="note empty:hidden">
      {error}
    </p>
  )
  const yours = images.length > 0 && (
    <Disclosure label={`See yours (${images.length})`} kind={panelKind}>
      <SavedPictures images={images} activeId={picture?.id ?? null} onSelect={(i) => void open(i)} onDelete={(i) => void remove(i)} />
    </Disclosure>
  )
  const privacy = (
    <div className="privacy">
      <span>Your pictures stay on this device.</span>
      {wide && yours}
    </div>
  )
  const shape = <Choice label="Video shape" options={SHAPES} value={aspect} onChange={(v) => update({ aspect: v })} />
  const looks = <Choice label="Look" options={LOOK_CHOICES} value={look} onChange={(v) => update({ look: v })} />
  const save = <SaveVideo name={picture?.name ?? ''} scene={pipeline.status === 'ready' ? pipeline.scene : null} aspect={aspect} sound={sound} />
  const toggles = (
    <div className="toggles">
      <button type="button" onClick={() => update({ sound: !sound })}>
        {sound ? 'Sound on' : 'Sound off'}
      </button>
      <button type="button" onClick={() => update({ showEquation: !showEquation })}>
        {showEquation ? 'Equation on' : 'Equation off'}
      </button>
      <button type="button" onClick={() => update({ showGhost: !showGhost })}>
        {showGhost ? 'Hide original' : 'Show original'}
      </button>
    </div>
  )
  const foot = (
    <div className="foot">
      {picture && !isSample(picture.id) && (
        <Disclosure label="Drawing looks wrong?" kind={panelKind}>
          <FixPanel picture={picture} fix={trace} warnings={pipeline.warnings} onChange={(t) => update({ trace: t })} />
        </Disclosure>
      )}
      <div className="credits">
        <span>
          Made by{' '}
          <a href={MAKER_URL} target="_blank" rel="noopener noreferrer">
            {MAKER_HANDLE}
          </a>
        </span>
        <span>
          Idea:{' '}
          <a href={CREATOR_URL} target="_blank" rel="noopener noreferrer">
            {CREATOR_HANDLE}
          </a>
        </span>
      </div>
    </div>
  )

  return (
    <>
      <PageBackground look={look} aspect={aspect} />
      <input ref={fileInput} type="file" accept={ACCEPTED_INPUT_ATTR} onChange={onFile} hidden aria-label="Picture file" />
      <main className={!wide && optionsOpen ? 'app options-open' : 'app'}>
        {!wide && (
          <header>
            <h1>CircleWave</h1>
            <button ref={optionsButton} type="button" aria-expanded={optionsOpen} aria-controls="options" onClick={() => setOptionsOpen(!optionsOpen)}>
              Options
            </button>
          </header>
        )}
        <section className="video" aria-label="Video">
          <Stage
            aspect={aspect}
            name={picture?.name ?? null}
            progress={pipeline.loading ? pipeline.progress : null}
            error={supported ? pipeline.error : 'This browser is too old for CircleWave. Update it, or try the latest Chrome, Safari, Firefox or Edge.'}
            onRetry={supported ? pipeline.retry : null}
            onAdd={pick}
            registerCanvas={pipeline.registerCanvas}
            onCanvasResized={pipeline.notifyCanvasResized}
          />
          <Playback duration={pipeline.duration} clock={clock} isPlaying={pipeline.isPlaying} disabled={pipeline.status !== 'ready'} onTogglePlay={togglePlay} onSeek={seek} />
        </section>
        {wide ? (
          <section className="controls" aria-label="Controls">
            <div>
              <h1>CircleWave</h1>
              <p className="lead">Turning circles redraw your picture in one line.</p>
            </div>
            <div>
              {pictures}
              {problem}
              {privacy}
            </div>
            {shape}
            {looks}
            {save}
            {toggles}
            {foot}
          </section>
        ) : (
          <section className="controls" aria-label="Controls">
            {pictures}
            {privacy}
            {problem}
            {save}
            <div id="options" hidden={!optionsOpen} role="group" aria-label="Options" className="sheet">
              <div>
                {shape}
                {looks}
                {toggles}
                {yours && <div className="foot">{yours}</div>}
                {foot}
              </div>
              <button type="button" className="primary" onClick={() => { setOptionsOpen(false); optionsButton.current?.focus() }}>
                Done
              </button>
            </div>
          </section>
        )}
      </main>
      {dragging && (
        <div className="drop" aria-hidden="true">
          Drop your picture
        </div>
      )}
    </>
  )
}

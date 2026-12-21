import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import { AccordionSection } from './components/AccordionSection'
import { CanvasStage } from './components/CanvasStage'
import { HarmonicsControls, TraceAppearanceControls } from './components/ControlsPanel'
import { ExportPanel } from './components/ExportPanel'
import { Footer } from './components/Footer'
import { PlaybackBar } from './components/PlaybackBar'
import type { SampleArtwork } from './components/samples'
import { UploadPanel } from './components/UploadPanel'
import { usePipeline } from './components/usePipeline'
import {
  clearImages,
  deleteImage,
  listImages,
  loadSettings,
  saveImage,
  saveSettings,
} from './lib/storage'
import {
  ACCEPTED_INPUT_ATTR,
  DEFAULT_APP_SETTINGS,
  getScheduleLabel,
  validateUploadFile,
} from './lib/storage/helpers'
import { autoHarmonics } from './lib/timeline'
import type { AppSettings, StoredImage } from './lib/types'

function isDesktopViewport(): boolean {
  if (typeof window === 'undefined') return true
  return window.innerWidth >= 1024
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [recentImages, setRecentImages] = useState<StoredImage[]>([])
  const [activeImageId, setActiveImageId] = useState<string | null>(null)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [loadingSampleId, setLoadingSampleId] = useState<string | null>(null)
  const [defaultSecondaryOpen] = useState<boolean>(isDesktopViewport)

  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const activeImage = recentImages.find((img) => img.id === activeImageId) ?? null

  // Hydrate persisted settings and recent images from IndexedDB on mount
  useEffect(() => {
    let cancelled = false
    const hydrate = async () => {
      const [savedSettings, images] = await Promise.all([loadSettings(), listImages()])
      if (cancelled) return
      if (savedSettings) {
        setSettings(savedSettings)
      }
      setRecentImages(images)
      if (images.length > 0) {
        setActiveImageId(images[0].id)
      }
      setSettingsLoaded(true)
    }
    void hydrate()
    return () => {
      cancelled = true
    }
  }, [])

  // Persist settings whenever updated after initial hydration
  useEffect(() => {
    if (!settingsLoaded) return
    void saveSettings(settings)
  }, [settings, settingsLoaded])

  const pipeline = usePipeline(activeImage, settings)
  const autoKs = pipeline.autoK !== null ? autoHarmonics(pipeline.autoK) : null

  const handleIngestFile = useCallback(async (file: File) => {
    setUploadError(null)
    const validation = validateUploadFile(file)
    if (!validation.ok) {
      setUploadError(validation.error)
      return
    }
    try {
      const stored = await saveImage(file)
      const updated = await listImages()
      setRecentImages(updated)
      setActiveImageId(stored.id)
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to store image locally.')
    }
  }, [])

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) {
      void handleIngestFile(file)
    }
  }

  const handlePickFileClick = useCallback(() => {
    fileInputRef.current?.click()
  }, [])

  const handleSelectSample = useCallback(
    async (sample: SampleArtwork) => {
      setUploadError(null)
      setLoadingSampleId(sample.id)
      try {
        const res = await fetch(sample.url)
        if (!res.ok) throw new Error(`Could not load sample "${sample.name}".`)
        const blob = await res.blob()
        const file = new File([blob], sample.filename, {
          type: blob.type || 'image/svg+xml',
        })
        await handleIngestFile(file)
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : 'Failed to load sample artwork.')
      } finally {
        setLoadingSampleId(null)
      }
    },
    [handleIngestFile],
  )

  const handleDeleteImage = useCallback(
    async (id: string) => {
      setUploadError(null)
      try {
        await deleteImage(id)
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : 'Could not delete image.')
        return
      }
      const updated = await listImages()
      setRecentImages(updated)
      setActiveImageId((prev) => {
        if (prev !== id) return prev
        return updated[0]?.id ?? null
      })
    },
    [],
  )

  const handleClearAll = useCallback(async () => {
    try {
      await clearImages()
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not clear images.')
      setRecentImages(await listImages())
      return
    }
    setRecentImages([])
    setActiveImageId(null)
    setUploadError(null)
  }, [])

  // Clipboard paste support (Ctrl+V / Cmd+V anywhere outside text inputs)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items
      if (!items) return
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) {
            e.preventDefault()
            const named =
              file.name && file.name !== 'image.png'
                ? file
                : new File([file], `pasted-${Date.now()}.png`, { type: file.type || 'image/png' })
            void handleIngestFile(named)
            return
          }
        }
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [handleIngestFile])

  // Global playback keyboard shortcuts: Space = play/pause, Left/Right = seek, R = restart
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target) {
        const tag = target.tagName
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable
        ) {
          return
        }
      }

      if (!activeImage) return

      if (e.code === 'Space') {
        e.preventDefault()
        pipeline.togglePlay()
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault()
        const step = e.shiftKey ? 5 : 1
        pipeline.seek(pipeline.currentTime - step)
      } else if (e.code === 'ArrowRight') {
        e.preventDefault()
        const step = e.shiftKey ? 5 : 1
        pipeline.seek(pipeline.currentTime + step)
      } else if (e.key === 'r' || e.key === 'R') {
        if (!e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault()
          pipeline.restart()
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeImage, pipeline])

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }))
  }, [])

  const updateTraceSettings = useCallback((patch: Partial<AppSettings['trace']>) => {
    setSettings((prev) => ({
      ...prev,
      trace: { ...prev.trace, ...patch },
    }))
  }, [])

  return (
    <div className="min-h-dvh w-full bg-[#050608] text-[#f3f4f6] flex flex-col overflow-x-clip">
      {/* Hidden shared file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_INPUT_ATTR}
        onChange={handleFileInputChange}
        className="sr-only"
        aria-label="Upload image file"
      />

      {/* Precision math-lab top bar */}
      <header className="w-full border-b border-[#181c24] bg-[#06070a]/95 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-[1800px] mx-auto px-3 sm:px-5 lg:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/favicon.svg"
              alt=""
              aria-hidden="true"
              className="w-7 h-7 rounded-md shrink-0"
            />
            <div className="min-w-0 flex items-baseline gap-2.5">
              <span className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-white leading-none">
                CircleWave
              </span>
              <span className="hidden md:inline font-serif italic text-xs text-[#8a909b] truncate">
                Fourier Epicycle Laboratory
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-mono text-[#8a909b] px-2.5 py-1 rounded-full border border-[#1d222b] bg-[#0b0d11]">
              <span className="w-1.5 h-1.5 rounded-full bg-[#3fd0c4]" aria-hidden="true" />
              Local-only
            </span>
            <button
              type="button"
              onClick={handlePickFileClick}
              className="min-h-[40px] px-3 rounded-lg border border-[#262d3b] bg-[#0f131b] hover:border-[#3fd0c4]/60 text-xs font-medium text-[#e6e9ef] hover:text-[#3fd0c4] transition inline-flex items-center gap-1.5 cursor-pointer"
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="M10 4.5v11M4.5 10h11"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
              <span>{activeImage ? 'New image' : 'Upload'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main responsive workspace: stacked on mobile/tablet, 2-col on lg+, centered max-width on ultrawide */}
      <main className="max-w-[1800px] w-full mx-auto flex-1 px-3 sm:px-5 lg:px-6 py-3 sm:py-4 lg:py-5">
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_370px] xl:grid-cols-[minmax(0,1fr)_400px] gap-4 lg:gap-5 items-start">
          {/* Left / Top: Canvas stage + Playback transport */}
          <div className="min-w-0 flex flex-col gap-3 lg:sticky lg:top-[4.75rem]">
            <CanvasStage
              activeImage={activeImage}
              aspect={settings.aspect}
              status={pipeline.status}
              progress={pipeline.progress}
              stage={pipeline.stage}
              error={pipeline.error}
              warnings={pipeline.warnings}
              traceMeta={pipeline.traceMeta}
              frameInfo={pipeline.frameInfo}
              totalRounds={pipeline.timeline.harmonics.length}
              showGhost={settings.showGhost}
              onRegisterCanvas={pipeline.registerCanvas}
              onCanvasResized={pipeline.notifyCanvasResized}
              onPickFileClick={handlePickFileClick}
              onDropFile={(f) => void handleIngestFile(f)}
              onSelectSample={(s) => void handleSelectSample(s)}
              onRetry={pipeline.retry}
              onCleanup={
                settings.trace.threshold < 0.9
                  ? () => updateTraceSettings({ threshold: Math.min(0.95, Math.round((settings.trace.threshold + 0.15) * 100) / 100) })
                  : null
              }
              loadingSampleId={loadingSampleId}
            />

            <PlaybackBar
              timeline={pipeline.timeline}
              duration={pipeline.duration}
              currentTime={pipeline.currentTime}
              frameInfo={pipeline.frameInfo}
              isPlaying={pipeline.isPlaying}
              disabled={!activeImage}
              onTogglePlay={pipeline.togglePlay}
              onRestart={pipeline.restart}
              onSeek={pipeline.seek}
            />
          </div>

          {/* Right / Bottom: Collapsible precision control panels */}
          <aside
            aria-label="Controls"
            className="min-w-0 flex flex-col gap-3 lg:max-h-[calc(100dvh-8.75rem)] lg:overflow-y-auto lg:pr-1 lab-scroll"
          >
            <AccordionSection
              title="Image & Recent"
              subtitle={activeImage ? activeImage.name : 'Upload or pick a sample'}
              badge={recentImages.length > 0 ? `${recentImages.length}` : undefined}
              accent="teal"
              defaultOpen={true}
            >
              <UploadPanel
                recentImages={recentImages}
                activeImageId={activeImageId}
                uploadError={uploadError}
                loadingSampleId={loadingSampleId}
                onPickFileClick={handlePickFileClick}
                onDropFile={(f) => void handleIngestFile(f)}
                onSelectImage={(img) => {
                  setUploadError(null)
                  setActiveImageId(img.id)
                }}
                onDeleteImage={(id) => void handleDeleteImage(id)}
                onClearAll={() => void handleClearAll()}
                onSelectSample={(s) => void handleSelectSample(s)}
              />
            </AccordionSection>

            <AccordionSection
              title="Harmonics Schedule"
              subtitle={getScheduleLabel(settings.schedule, autoKs)}
              badge={`${pipeline.duration}s`}
              accent="gold"
              defaultOpen={true}
            >
              <HarmonicsControls
                schedule={settings.schedule}
                autoK={pipeline.autoK}
                roundSeconds={settings.roundSeconds}
                onChangeSchedule={(schedule) => updateSettings({ schedule })}
                onChangeRoundSeconds={(roundSeconds) => updateSettings({ roundSeconds })}
              />
            </AccordionSection>

            <AccordionSection
              title="Trace & Canvas"
              subtitle={`${settings.trace.mode} · ${settings.aspect}`}
              accent="teal"
              defaultOpen={defaultSecondaryOpen}
            >
              <TraceAppearanceControls
                settings={settings}
                onUpdate={updateSettings}
                onUpdateTrace={updateTraceSettings}
              />
            </AccordionSection>

            <AccordionSection
              title="Export Video"
              subtitle="Watermarked MP4 · Local encode"
              accent="gold"
              defaultOpen={defaultSecondaryOpen}
            >
              <ExportPanel
                activeImage={activeImage}
                scene={pipeline.scene}
                aspect={settings.aspect}
                timeline={pipeline.timeline}
                defaultSound={settings.sound}
                ready={pipeline.status === 'ready'}
              />
            </AccordionSection>
          </aside>
        </div>
      </main>

      <Footer />
    </div>
  )
}

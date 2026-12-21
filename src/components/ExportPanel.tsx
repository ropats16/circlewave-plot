import { useEffect, useMemo, useRef, useState } from 'react'
import { exportVideo } from '../lib/export'
import { totalDuration } from '../lib/timeline'
import {
  buildExportFilename,
  computeExportDimensions,
  type ExportResolution,
} from '../lib/storage/helpers'
import type { AspectPreset, ExportResult, Scene, StoredImage, Timeline } from '../lib/types'
import { WATERMARK_TEXT } from '../lib/types'

interface ExportPanelProps {
  activeImage: StoredImage | null
  scene: Scene | null
  aspect: AspectPreset
  timeline: Timeline
  defaultSound: boolean
  /** False while (re)tracing: the scene may be stale. */
  ready: boolean
}

// Stable per-object ids so any new Scene (re-trace, ghost toggle…) invalidates a finished export.
const sceneIds = new WeakMap<Scene, number>()
let nextSceneId = 1
function sceneId(scene: Scene | null): number {
  if (!scene) return 0
  let id = sceneIds.get(scene)
  if (!id) {
    id = nextSceneId++
    sceneIds.set(scene, id)
  }
  return id
}

function detectDefaultResolution(): ExportResolution {
  if (typeof window === 'undefined') return '1080p'
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
  return coarsePointer || window.innerWidth < 768 ? '720p' : '1080p'
}

export function ExportPanel({
  activeImage,
  scene,
  aspect,
  timeline,
  defaultSound,
  ready,
}: ExportPanelProps) {
  const [resolution, setResolution] = useState<ExportResolution>(detectDefaultResolution)
  const [fps, setFps] = useState<30 | 60>(30)
  const [audioOverride, setAudioOverride] = useState<boolean | null>(null)

  const [exporting, setExporting] = useState(false)
  const [progress, setProgress] = useState(0)
  const [exportError, setExportError] = useState<string | null>(null)
  const [completed, setCompleted] = useState<{
    key: string
    result: ExportResult
    url: string
  } | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const downloadUrlRef = useRef<string | null>(null)

  const includeAudio = audioOverride ?? defaultSound

  const currentKey = `${activeImage?.id ?? ''}:${sceneId(scene)}:${aspect}:${resolution}:${fps}:${includeAudio}:${timeline.harmonics.join(',')}:${timeline.roundSeconds}`
  const activeCompleted = ready && completed && completed.key === currentKey ? completed : null
  const result = activeCompleted?.result ?? null
  const downloadUrl = activeCompleted?.url ?? null

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      if (downloadUrlRef.current) {
        URL.revokeObjectURL(downloadUrlRef.current)
        downloadUrlRef.current = null
      }
    }
  }, [])

  const dims = useMemo(() => computeExportDimensions(aspect, resolution), [aspect, resolution])
  const exportSeconds = totalDuration(timeline)
  const longExport = exportSeconds > 120 || (exportSeconds > 60 && resolution === '1080p' && detectDefaultResolution() === '720p')

  const filename = useMemo(() => {
    const ext = result?.extension ?? 'mp4'
    return buildExportFilename(activeImage?.name ?? 'circlewave', timeline.harmonics, ext)
  }, [activeImage?.name, timeline.harmonics, result?.extension])

  const handleExport = async () => {
    if (!scene || !ready || exporting) return
    const controller = new AbortController()
    abortRef.current = controller
    setExporting(true)
    setProgress(0)
    setExportError(null)
    if (downloadUrlRef.current) {
      URL.revokeObjectURL(downloadUrlRef.current)
      downloadUrlRef.current = null
    }
    setCompleted(null)

    try {
      const exported = await exportVideo(
        scene,
        {
          width: dims.width,
          height: dims.height,
          fps,
          bitrate: dims.bitrate,
          audio: includeAudio,
          watermarkText: WATERMARK_TEXT,
        },
        controller.signal,
        (p) => {
          setProgress(Math.min(1, Math.max(0, p)))
        },
      )
      if (!controller.signal.aborted) {
        const nextUrl = URL.createObjectURL(exported.blob)
        downloadUrlRef.current = nextUrl
        setProgress(1)
        setCompleted({ key: currentKey, result: exported, url: nextUrl })
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setExportError('Export cancelled.')
      } else {
        setExportError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      abortRef.current = null
      setExporting(false)
    }
  }

  const handleCancel = () => {
    abortRef.current?.abort()
  }

  return (
    <div className="flex flex-col gap-3.5 pt-2">
      {/* Resolution */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <span className="text-[11px] uppercase tracking-[0.1em] text-[#8a909b]">Resolution</span>
          <span className="font-mono text-[11px] text-[#cfd5df]">
            {dims.width} × {dims.height}
          </span>
        </div>
        <div
          role="radiogroup"
          aria-label="Export resolution"
          className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#07090d] border border-[#1d222b]"
        >
          {(['720p', '1080p'] as const).map((res) => {
            const active = resolution === res
            return (
              <button
                key={res}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={exporting}
                onClick={() => setResolution(res)}
                className={`min-h-[44px] rounded-lg text-xs font-medium transition cursor-pointer disabled:opacity-50 ${
                  active
                    ? 'bg-[#171d27] text-[#e0b34a] border border-[#e0b34a]/40'
                    : 'text-[#9aa1ad] hover:text-white border border-transparent'
                }`}
              >
                {res}
              </button>
            )
          })}
        </div>
      </div>

      {/* Frame rate & Sound */}
      <div className="grid grid-cols-2 gap-2.5">
        <div>
          <span className="block text-[11px] uppercase tracking-[0.1em] text-[#8a909b] mb-2">
            Frame rate
          </span>
          <div
            role="radiogroup"
            aria-label="Export frame rate"
            className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#07090d] border border-[#1d222b]"
          >
            {([30, 60] as const).map((val) => {
              const active = fps === val
              return (
                <button
                  key={val}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={exporting}
                  onClick={() => setFps(val)}
                  className={`min-h-[44px] rounded-lg font-mono text-xs font-medium transition cursor-pointer disabled:opacity-50 ${
                    active
                      ? 'bg-[#171d27] text-[#3fd0c4] border border-[#3fd0c4]/40'
                      : 'text-[#9aa1ad] hover:text-white border border-transparent'
                  }`}
                >
                  {val}
                </button>
              )
            })}
          </div>
        </div>

        <div>
          <span className="block text-[11px] uppercase tracking-[0.1em] text-[#8a909b] mb-2">
            Audio track
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={includeAudio}
            disabled={exporting}
            onClick={() => setAudioOverride(!includeAudio)}
            className={`w-full min-h-[54px] px-3 rounded-xl border text-xs font-medium flex items-center justify-between transition cursor-pointer disabled:opacity-50 ${
              includeAudio
                ? 'border-[#3fd0c4]/40 bg-[#111720] text-[#e6e9ef]'
                : 'border-[#1d222b] bg-[#07090d] text-[#8a909b]'
            }`}
          >
            <span>Chimes</span>
            <span className="font-mono text-[11px] text-[#3fd0c4]">{includeAudio ? 'ON' : 'OFF'}</span>
          </button>
        </div>
      </div>

      {/* Export / Cancel actions */}
      {!exporting ? (
        <button
          type="button"
          onClick={() => void handleExport()}
          disabled={!scene || !ready}
          className="w-full min-h-[48px] px-4 rounded-xl bg-[#e0b34a] text-[#050608] font-semibold text-sm hover:bg-[#edc462] active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed transition inline-flex items-center justify-center gap-2 cursor-pointer"
        >
          <svg className="w-4 h-4" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path
              d="M10 3.5v9m0 0-3.5-3.5M10 12.5l3.5-3.5M4 14.5v1A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5v-1"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Export MP4 video
        </button>
      ) : (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-[#2a3140] bg-[#07090d] p-3 flex flex-col gap-2.5"
        >
          <div className="flex items-center justify-between text-xs">
            <span className="text-[#e6e9ef]">Encoding video…</span>
            <span className="font-mono text-[#e0b34a] tabular-nums">
              {Math.round(progress * 100)}%
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-[#1a1f29] overflow-hidden">
            <div
              className="h-full bg-[#e0b34a] transition-all duration-150"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>
          <button
            type="button"
            onClick={handleCancel}
            className="min-h-[44px] w-full rounded-lg border border-red-400/40 bg-red-950/30 text-red-200 hover:bg-red-950/50 text-xs font-medium transition cursor-pointer"
          >
            Cancel export
          </button>
        </div>
      )}

      {longExport && (
        <p className="text-[11px] text-[#e0b34a]">
          Long video ({Math.round(exportSeconds)}s). Encoding happens in memory — on phones prefer 720p or fewer/shorter rounds.
        </p>
      )}

      {scene && !ready && (
        <p className="text-[11px] text-[#7c8390]">Re-tracing… export unlocks when the new trace is ready.</p>
      )}

      {!scene && (
        <p className="text-[11px] text-[#7c8390]">
          {activeImage
            ? 'Export unlocks once the trace and Fourier spectrum complete.'
            : 'Upload or pick a sample image to enable video export.'}
        </p>
      )}

      {/* Export error */}
      {exportError && (
        <div
          role="alert"
          className="rounded-lg border border-[#e0b34a]/40 bg-[#e0b34a]/10 px-3 py-2 text-xs text-[#f2d079]"
        >
          {exportError}
        </div>
      )}

      {/* Completed download link */}
      {result && downloadUrl && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-[#3fd0c4]/45 bg-[#3fd0c4]/10 p-3 flex flex-col gap-2"
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-[#3fd0c4]">Video ready</span>
            <span className="font-mono text-[11px] text-[#cfd5df]">
              {(result.blob.size / (1024 * 1024)).toFixed(2)} MB · {result.method}
            </span>
          </div>
          <a
            href={downloadUrl}
            download={filename}
            className="min-h-[44px] w-full rounded-lg bg-[#3fd0c4] text-[#050608] font-semibold text-xs hover:bg-[#5ce0d4] transition inline-flex items-center justify-center gap-2 px-3 text-center break-all"
          >
            Download {filename}
          </a>
          {includeAudio && !result.hasAudio && (
            <p className="text-[11px] text-[#e0b34a]">
              Exported without sound — this browser can’t encode audio. Try a current Chrome or Safari for chimes.
            </p>
          )}
        </div>
      )}

      {/* Watermark note */}
      <p className="text-[11px] text-[#8a909b] pt-1 border-t border-[#161a22]">
        Videos are watermarked{' '}
        <span className="font-mono text-[#cfd5df]">{WATERMARK_TEXT}</span>.
      </p>
    </div>
  )
}

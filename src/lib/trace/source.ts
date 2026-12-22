/**
 * What is this file really? Read from its first bytes, not its name, so a
 * mislabelled, unsupported or enormous picture is turned away with a clear
 * reason before anything tries to decode it.
 */
import { TraceError } from './pipeline'

export type SourceType = 'jpeg' | 'png' | 'gif' | 'webp' | 'bmp' | 'ico' | 'tiff' | 'heic' | 'avif' | 'svg' | 'unknown'

export interface SourceInfo {
  type: SourceType
  /** 0 when the header does not say. */
  width: number
  height: number
}

/** Enough to get past the camera data and colour profile of a phone photo. */
const HEAD_BYTES = 1 << 20
const MAX_SVG_BYTES = 8 * 1024 * 1024
/** Decoding takes 4 bytes per pixel, whatever the file size. */
const MAX_PIXELS = 120e6
const MAX_PIXELS_PHONE = 64e6
const HEIC_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']

const MIME: Partial<Record<SourceType, string>> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  tiff: 'image/tiff',
  heic: 'image/heic',
  avif: 'image/avif',
  svg: 'image/svg+xml',
}

export function readHeader(b: Uint8Array): SourceInfo {
  const info = (type: SourceType, width = 0, height = 0): SourceInfo => ({ type, width, height })
  const text = (at: number, n: number): string => String.fromCharCode(...b.subarray(at, at + n))
  const be16 = (i: number): number => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0)
  const le16 = (i: number): number => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8)
  const be32 = (i: number): number => be16(i) * 65536 + be16(i + 2)
  const le32 = (i: number): number => le16(i) + le16(i + 2) * 65536
  const le24 = (i: number): number => le16(i) + (b[i + 2] ?? 0) * 65536

  if (b[0] === 0x89 && text(1, 3) === 'PNG') return info('png', be32(16), be32(20))
  if (b[0] === 0xff && b[1] === 0xd8) return info('jpeg', ...jpegSize(b, be16))
  if (text(0, 4) === 'GIF8') return info('gif', le16(6), le16(8))
  if (text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') {
    const kind = text(12, 4)
    if (kind === 'VP8X') return info('webp', le24(24) + 1, le24(27) + 1)
    if (kind === 'VP8 ') return info('webp', le16(26) & 0x3fff, le16(28) & 0x3fff)
    if (kind === 'VP8L') {
      const v = le32(21)
      return info('webp', (v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1)
    }
    return info('webp')
  }
  if (text(0, 2) === 'BM') return info('bmp', le32(18), Math.abs(le32(22) | 0))
  if (be32(0) === 0x100) return info('ico')
  if (text(0, 4) === 'II*\0' || text(0, 4) === 'MM\0*') return info('tiff')
  if (text(4, 4) === 'ftyp') {
    const brands = text(8, Math.min(be32(0), 64) - 8)
    if (brands.includes('avif')) return info('avif')
    if (HEIC_BRANDS.some((k) => brands.includes(k))) return info('heic')
  }
  const wide = (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)
  const start = wide ? text(0, 8192).split('\0').join('') : text(0, 8192)
  if (/<svg[\s>]/i.test(start)) return info('svg')
  return info('unknown')
}

function jpegSize(b: Uint8Array, be16: (i: number) => number): [number, number] {
  let i = 2
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i++
      continue
    }
    const marker = b[i + 1]
    if (marker === 0xff) {
      i++
      continue
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return [be16(i + 7), be16(i + 5)]
    }
    if (marker === 0xda) break
    const bare = marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)
    i += bare ? 2 : 2 + Math.max(2, be16(i + 2))
  }
  return [0, 0]
}

function isPhone(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
}

/** Header of a picture we can take on; throws a `TraceError` with the reason if not. */
export async function inspectSource(blob: Blob): Promise<SourceInfo> {
  const head = new Uint8Array(await blob.slice(0, HEAD_BYTES).arrayBuffer())
  const info = readHeader(head)
  if (info.type === 'unknown') throw new TraceError('Not a picture this app knows.', [], 'decode')
  const pixels = info.width * info.height
  if (pixels > (isPhone() ? MAX_PIXELS_PHONE : MAX_PIXELS) || (info.type === 'svg' && blob.size > MAX_SVG_BYTES)) {
    throw new TraceError(`Too large to decode: ${info.width}x${info.height}, ${blob.size} bytes.`, [], 'too-large')
  }
  if (info.type === 'svg' && isUseBomb(await blob.text())) {
    throw new TraceError('SVG repeats itself too many times.', [], 'too-large')
  }
  return info
}

/** More elements than any browser draws without freezing. */
const MAX_SVG_ELEMENTS = 300_000

/**
 * A few hundred bytes of nested `<use>` can stand for billions of shapes and
 * freeze the page wherever the picture is shown. Counts without expanding.
 */
export function isUseBomb(svg: string): boolean {
  if (!/<(?:\w+:)?use\b/i.test(svg)) return false
  // One entry per element: its id, what it repeats, and its parent.
  const ids = new Map<string, number>()
  const refs: (string | null)[] = []
  const children: number[][] = []
  const open: number[] = []
  const tag = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^"'>])*?)(\/?)>/g
  for (let m = tag.exec(svg); m; m = tag.exec(svg)) {
    if (!m[2]) continue
    if (m[1]) {
      open.pop()
      continue
    }
    const at = refs.length
    const id = /(?:^|\s)id\s*=\s*["']([^"']*)["']/.exec(m[3])
    if (id && !ids.has(id[1])) ids.set(id[1], at)
    const href = /(?:^|:)use$/i.test(m[2]) ? /href\s*=\s*["']\s*#([^"']*)["']/.exec(m[3]) : null
    refs.push(href ? href[1] : null)
    children.push([])
    if (open.length) children[open[open.length - 1]].push(at)
    if (!m[4]) open.push(at)
  }
  // Depth first with a stack; a reference back to itself draws nothing.
  const size = new Float64Array(refs.length).fill(-1)
  const busy = new Uint8Array(refs.length)
  const parts = (i: number): number[] => {
    const target = refs[i] === null ? undefined : ids.get(refs[i]!)
    return target === undefined ? children[i] : [...children[i], target]
  }
  const stack = refs.length ? [0] : []
  while (stack.length) {
    const i = stack[stack.length - 1]
    if (size[i] >= 0) {
      stack.pop()
      continue
    }
    const todo = busy[i] ? [] : parts(i).filter((j) => size[j] < 0 && !busy[j])
    busy[i] = 1
    if (todo.length) {
      for (const j of todo) stack.push(j)
      continue
    }
    size[i] = parts(i).reduce((sum, j) => sum + Math.max(0, size[j]), 1)
    stack.pop()
    if (size[i] > MAX_SVG_ELEMENTS) return true
  }
  return false
}

/** The same bytes under their real type; browsers trust the label for some formats. */
export function relabel(blob: Blob, type: SourceType): Blob {
  const mime = MIME[type]
  return mime && blob.type !== mime ? new Blob([blob], { type: mime }) : blob
}

/**
 * Check a file the user just picked, before it is stored or replaces the
 * current picture: a damaged file, or a format this browser lacks, stops here.
 */
export async function checkPicture(file: Blob): Promise<void> {
  const { type } = await inspectSource(file)
  if (type === 'svg') return
  const url = URL.createObjectURL(relabel(file, type))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
  } catch {
    throw decodeError(type)
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function decodeError(type: SourceType): TraceError {
  return new TraceError(`The picture (${type}) could not be decoded.`, [], type === 'heic' ? 'heic' : 'decode')
}

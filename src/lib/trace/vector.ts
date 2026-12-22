import type { PointPath, TraceOptions, TraceResult, TraceWarning } from '../types'
import { TraceError } from './pipeline'
import { flattenPath, polylineSampler, type PathSampler } from './pathSampler'
import type { Polyline } from './polylines'
import { rgbaToGrayscale } from './preprocess'
import {
  computeContentBox,
  normalizePath,
  resampleClosedTour,
  type ContentBox,
} from './resample'
import { buildClosedTour, type TourResult } from './tour'

const SVG_NS = 'http://www.w3.org/2000/svg'
const TARGET_LONGEST_SIDE = 2048
const TARGET_STEP_PX = 0.5
const MAX_SAMPLES_PER_SUBPATH = 65536
const MAX_TOTAL_SAMPLES = 300000
/** Longest stretch of work before letting the page draw. */
const MAX_BUSY_MS = 30
const MAX_USE_DEPTH = 6
const MAX_USE_EXPANSIONS = 500

const BLOCKED_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'link',
  'meta',
  'base',
  'handler',
])

const NON_RENDERED_ANCESTORS =
  'defs, clipPath, mask, pattern, marker, symbol, linearGradient, radialGradient, filter, title, desc, metadata'

const GEOMETRY_SELECTOR = 'path, line, polyline, polygon, rect, circle, ellipse'

const CLOSED_SHAPE_TAGS = new Set(['circle', 'ellipse', 'rect', 'polygon'])

const URL_STYLE_ATTRS = new Set([
  'fill',
  'stroke',
  'filter',
  'clip-path',
  'mask',
  'marker-start',
  'marker-mid',
  'marker-end',
])

export interface SvgViewBox {
  x: number
  y: number
  width: number
  height: number
}

export interface ResolvedSvgViewport {
  width: number
  height: number
  sourceWidth: number
  sourceHeight: number
  viewBox: SvgViewBox | null
}

export interface SvgSubpath {
  d: string
  closed: boolean
}

export interface VectorPureResult {
  path: PointPath
  box: ContentBox
  aspect: number
  contourCount: number
  connectorLengthRatio: number
  warnings: TraceWarning[]
}

function createAbortError(): DOMException {
  return new DOMException('Trace aborted', 'AbortError')
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError()
  }
}

// ---------- Sanitization (pure string + DOM) ----------

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

function stripControlAndSpace(str: string): string {
  let out = ''
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) > 32) {
      out += str[i]
    }
  }
  return out
}

/** True only for safe internal fragment references like `#grad1`. */
export function isSafeInternalHref(raw: string): boolean {
  const decoded = stripControlAndSpace(decodeBasicEntities(raw))
  if (!decoded.startsWith('#')) return false
  if (decoded.length < 2) return false
  if (/javascript:|vbscript:|data:/i.test(decoded)) return false
  return true
}

/**
 * Strip `@import` rules, `expression()`, `javascript:`, and any external
 * `url(...)` references (anything other than `url(#id)`) from CSS text.
 */
export function sanitizeCssText(css: string): string {
  let out = css.replace(/@import\b[^;\n]*(?:;|\n|$)/gi, '')
  out = out.replace(/url\(\s*([^)]*?)\s*\)/gi, (_match, rawInner: string) => {
    const inner = rawInner.trim().replace(/^['"]|['"]$/g, '').trim()
    return isSafeInternalHref(inner) ? `url(${inner})` : 'none'
  })
  out = out.replace(/expression\s*\(/gi, 'invalid(')
  out = out.replace(/javascript\s*:/gi, '')
  out = out.replace(/vbscript\s*:/gi, '')
  return out
}

const BLOCKED_TAG_PATTERN =
  '(?:script|foreignobject|iframe|object|embed|applet|link|meta|base|handler)'

function sanitizeTagAttributes(tagOpen: string): string {
  // Match `<tagName ... >` or `<tagName ... />`
  const m = /^<\s*([a-zA-Z0-9:_-]+)([\s\S]*?)(\/?)\s*>$/.exec(tagOpen)
  if (!m) return tagOpen
  const tagName = m[1]
  const rawAttrs = m[2]
  const selfClose = m[3]

  if (!rawAttrs.trim()) return tagOpen

  const kept: string[] = []
  const attrRe =
    /([a-zA-Z_:][a-zA-Z0-9:._-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let match: RegExpExecArray | null
  while ((match = attrRe.exec(rawAttrs)) !== null) {
    const attrName = match[1]
    const lowerName = attrName.toLowerCase()
    const localName = lowerName.includes(':')
      ? lowerName.slice(lowerName.indexOf(':') + 1)
      : lowerName

    const doubleQuoted = match[2]
    const singleQuoted = match[3]
    const unquoted = match[4]
    const value = doubleQuoted ?? singleQuoted ?? unquoted

    // Strip all event handlers (onload, onclick, onerror, onbegin, ...)
    if (localName.startsWith('on') || lowerName.startsWith('on')) {
      continue
    }

    if (value === undefined) {
      kept.push(attrName)
      continue
    }

    const normalizedVal = stripControlAndSpace(decodeBasicEntities(value))
    if (/^(?:javascript|vbscript):/i.test(normalizedVal)) {
      continue
    }

    // Block external href / xlink:href / src
    if (localName === 'href' || localName === 'src') {
      if (!isSafeInternalHref(value)) {
        continue
      }
      kept.push(`${attrName}="${value.replace(/"/g, '&quot;')}"`)
      continue
    }

    // Sanitize inline style & presentation url(...) references
    if (localName === 'style' || URL_STYLE_ATTRS.has(localName)) {
      const cleanVal = sanitizeCssText(value)
      kept.push(`${attrName}="${cleanVal.replace(/"/g, '&quot;')}"`)
      continue
    }

    kept.push(`${attrName}="${value.replace(/"/g, '&quot;')}"`)
  }

  return kept.length > 0
    ? `<${tagName} ${kept.join(' ')}${selfClose}>`
    : `<${tagName}${selfClose}>`
}

function replaceOpeningTags(
  xml: string,
  transform: (tag: string) => string,
): string {
  const len = xml.length
  let out = ''
  let i = 0

  while (i < len) {
    const start = xml.indexOf('<', i)
    if (start === -1) {
      out += xml.slice(i)
      break
    }
    out += xml.slice(i, start)

    // Skip comments, CDATA, processing instructions, closing tags
    if (start + 1 >= len || !/[a-zA-Z]/.test(xml[start + 1])) {
      out += '<'
      i = start + 1
      continue
    }

    // Scan to matching '>' while respecting single/double quoted attribute values
    let j = start + 1
    let quote: string | null = null
    while (j < len) {
      const ch = xml[j]
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      j++
    }

    if (j >= len) {
      out += xml.slice(start)
      break
    }

    const rawTag = xml.slice(start, j + 1)
    out += transform(rawTag)
    i = j + 1
  }

  return out
}

/**
 * Pure string-level SVG sanitizer (usable in Node without DOM).
 * Strips DOCTYPE/ENTITY declarations, `<script>`, `<foreignObject>` and other
 * active/embedded tags, `on*` event attributes, external `href`/`src` URLs,
 * and external CSS `@import` / `url(...)` references.
 */
export function sanitizeSvgString(svgText: string): string {
  let out = svgText

  // Strip DOCTYPE (including optional internal subset [...]) and ENTITY declarations
  out = out.replace(/<!DOCTYPE\b[\s\S]*?(?:\[[\s\S]*?\]\s*)?>/gi, '')
  out = out.replace(/<!ENTITY\b[\s\S]*?>/gi, '')

  // Repeatedly strip dangerous elements (handles nested obfuscation like <scr<script>ipt>)
  const pairedRe = new RegExp(
    `<\\s*${BLOCKED_TAG_PATTERN}\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*${BLOCKED_TAG_PATTERN}\\s*>`,
    'gi',
  )
  const selfClosingRe = new RegExp(
    `<\\s*${BLOCKED_TAG_PATTERN}\\b[^>]*\\/?>`,
    'gi',
  )
  const closingRe = new RegExp(`<\\s*\\/\\s*${BLOCKED_TAG_PATTERN}\\s*>`, 'gi')

  let prev = ''
  let guard = 0
  while (out !== prev && guard++ < 8) {
    prev = out
    out = out.replace(pairedRe, '')
    out = out.replace(selfClosingRe, '')
    out = out.replace(closingRe, '')
  }

  // Sanitize contents of <style> blocks
  out = out.replace(
    /(<\s*style\b[^>]*>)([\s\S]*?)(<\s*\/\s*style\s*>)/gi,
    (_m, open: string, css: string, close: string) =>
      `${open}${sanitizeCssText(css)}${close}`,
  )

  // Sanitize attributes on every remaining opening/self-closing tag (quote-aware)
  out = replaceOpeningTags(out, sanitizeTagAttributes)

  return out
}

/**
 * Second-layer DOM sanitizer applied to a `DOMParser`-parsed SVG before it is
 * ever attached to the live document.
 */
function sanitizeSvgElement(root: SVGSVGElement): void {
  const stack: Element[] = [root]
  while (stack.length > 0) {
    const el = stack.pop()!
    const tag = el.localName.toLowerCase()

    if (el !== root && (BLOCKED_TAGS.has(tag) || tag === 'image')) {
      el.remove()
      continue
    }

    if (tag === 'style' && el.textContent) {
      el.textContent = sanitizeCssText(el.textContent)
    }

    const attrs = Array.from(el.attributes)
    for (const attr of attrs) {
      const lower = attr.name.toLowerCase()
      const local = attr.localName.toLowerCase()
      const val = attr.value

      if (lower.startsWith('on') || local.startsWith('on')) {
        el.removeAttributeNode(attr)
        continue
      }

      const norm = stripControlAndSpace(decodeBasicEntities(val))
      if (/^(?:javascript|vbscript):/i.test(norm)) {
        el.removeAttributeNode(attr)
        continue
      }

      if (local === 'href' || local === 'src') {
        if (!isSafeInternalHref(val)) {
          el.removeAttributeNode(attr)
        }
        continue
      }

      if (local === 'style' || URL_STYLE_ATTRS.has(local)) {
        const clean = sanitizeCssText(val)
        if (clean !== val) {
          el.setAttribute(attr.name, clean)
        }
      }
    }

    for (let i = el.children.length - 1; i >= 0; i--) {
      stack.push(el.children[i])
    }
  }
}

// ---------- Unit conversion & viewport resolution (pure) ----------

const UNIT_TO_PX: Record<string, number> = {
  '': 1,
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  pt: 96 / 72,
  pc: 16,
  q: 96 / 101.6,
  em: 16,
  rem: 16,
}

/**
 * Parse an SVG length attribute (e.g. `512`, `200px`, `10cm`, `72pt`) into CSS
 * pixels at 96 DPI. Returns `null` for percentage, empty, invalid, or <= 0 values.
 */
export function parseSvgLength(raw: string | null | undefined): number | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.endsWith('%')) return null
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z]*)$/i.exec(trimmed)
  if (!m) return null
  const num = Number.parseFloat(m[1])
  if (!Number.isFinite(num) || num <= 0) return null
  const factor = UNIT_TO_PX[m[2].toLowerCase()]
  if (factor === undefined) return null
  return num * factor
}

/** Parse an SVG `viewBox` string (`minX minY width height`). */
export function parseViewBox(raw: string | null | undefined): SvgViewBox | null {
  if (!raw) return null
  const parts = raw
    .trim()
    .split(/[\s,]+/)
    .map((s) => Number.parseFloat(s))
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null
  const [x, y, width, height] = parts
  if (width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

/**
 * Resolve target SVG screen-space dimensions scaled so the longest side equals
 * `targetLongestSide` (default 2048px). Returns `null` if neither `viewBox` nor
 * usable `width`/`height` are present (caller should fall back to `getBBox()`).
 */
export function resolveSvgViewport(
  dims: {
    viewBox?: string | null
    width?: string | null
    height?: string | null
  },
  targetLongestSide = TARGET_LONGEST_SIDE,
): ResolvedSvgViewport | null {
  const vb = parseViewBox(dims.viewBox)
  const wAttr = parseSvgLength(dims.width)
  const hAttr = parseSvgLength(dims.height)

  let sourceWidth: number
  let sourceHeight: number

  if (wAttr !== null && hAttr !== null) {
    sourceWidth = wAttr
    sourceHeight = hAttr
  } else if (vb !== null) {
    if (wAttr !== null) {
      sourceWidth = wAttr
      sourceHeight = (wAttr * vb.height) / vb.width
    } else if (hAttr !== null) {
      sourceHeight = hAttr
      sourceWidth = (hAttr * vb.width) / vb.height
    } else {
      sourceWidth = vb.width
      sourceHeight = vb.height
    }
  } else if (wAttr !== null) {
    sourceWidth = wAttr
    sourceHeight = wAttr
  } else if (hAttr !== null) {
    sourceWidth = hAttr
    sourceHeight = hAttr
  } else {
    return null
  }

  const longest = Math.max(sourceWidth, sourceHeight)
  const scale = targetLongestSide / longest
  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
    sourceWidth,
    sourceHeight,
    viewBox: vb,
  }
}

// ---------- SVG Path `d` Subpath Splitting (pure) ----------

function isCommandChar(ch: string): boolean {
  return /^[MmLlHhVvCcSsQqTtAaZz]$/.test(ch)
}

function readNumberAt(
  d: string,
  start: number,
): { value: number; next: number } | null {
  const len = d.length
  let i = start
  while (i < len && (d[i] === ' ' || d[i] === '\t' || d[i] === '\n' || d[i] === '\r' || d[i] === ',')) {
    i++
  }
  if (i >= len) return null

  const numStart = i
  if (d[i] === '+' || d[i] === '-') i++

  let hasDigits = false
  while (i < len && d[i] >= '0' && d[i] <= '9') {
    hasDigits = true
    i++
  }
  if (i < len && d[i] === '.') {
    i++
    while (i < len && d[i] >= '0' && d[i] <= '9') {
      hasDigits = true
      i++
    }
  }
  if (!hasDigits) return null

  if (i < len && (d[i] === 'e' || d[i] === 'E')) {
    let expIdx = i + 1
    if (expIdx < len && (d[expIdx] === '+' || d[expIdx] === '-')) expIdx++
    const expDigitStart = expIdx
    while (expIdx < len && d[expIdx] >= '0' && d[expIdx] <= '9') expIdx++
    if (expIdx > expDigitStart) {
      i = expIdx
    }
  }

  const value = Number.parseFloat(d.slice(numStart, i))
  if (!Number.isFinite(value)) return null
  return { value, next: i }
}

function readFlagAt(
  d: string,
  start: number,
): { value: number; next: number } | null {
  const len = d.length
  let i = start
  while (i < len && (d[i] === ' ' || d[i] === '\t' || d[i] === '\n' || d[i] === '\r' || d[i] === ',')) {
    i++
  }
  if (i >= len) return null
  if (d[i] === '0' || d[i] === '1') {
    return { value: d[i] === '1' ? 1 : 0, next: i + 1 }
  }
  return null
}

function skipSeparators(d: string, start: number): number {
  let i = start
  const len = d.length
  while (i < len && (d[i] === ' ' || d[i] === '\t' || d[i] === '\n' || d[i] === '\r' || d[i] === ',')) {
    i++
  }
  return i
}

function fmtNum(v: number): string {
  if (Object.is(v, -0)) return '0'
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(6)))
}

/**
 * Split an SVG `<path d="...">` string into standalone subpaths at every `M`/`m`
 * command, converting relative `m` coordinates to absolute `M x y` by tracking
 * the exact current point through all SVG path commands (including compact arc
 * flags and `Z`/`z` cursor resets).
 */
export function splitSvgPathData(d: string): SvgSubpath[] {
  const subpaths: SvgSubpath[] = []
  const len = d.length
  let i = skipSeparators(d, 0)

  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  let currentParts: string[] | null = null
  let hasDrawCmd = false
  let currentClosed = false
  let cmd = ''

  const flushSubpath = (): void => {
    if (currentParts && currentParts.length > 0 && hasDrawCmd) {
      subpaths.push({
        d: currentParts.join(' '),
        closed: currentClosed,
      })
    }
    currentParts = null
    hasDrawCmd = false
    currentClosed = false
  }

  const readNums = (count: number): number[] | null => {
    const out: number[] = []
    let pos = i
    for (let k = 0; k < count; k++) {
      const r = readNumberAt(d, pos)
      if (!r) return null
      out.push(r.value)
      pos = r.next
    }
    i = pos
    return out
  }

  while (i < len) {
    i = skipSeparators(d, i)
    if (i >= len) break

    const ch = d[i]
    if (isCommandChar(ch)) {
      cmd = ch
      i++
    } else if (!cmd) {
      break
    }

    const upper = cmd.toUpperCase()
    const isRel = cmd !== upper

    if (upper === 'Z') {
      if (currentParts) {
        currentParts.push('Z')
        currentClosed = true
        if (Math.hypot(cx - sx, cy - sy) > 1e-9) {
          hasDrawCmd = true
        }
      }
      cx = sx
      cy = sy
      cmd = ''
      continue
    }

    if (upper === 'M') {
      const pair = readNums(2)
      if (!pair) break
      flushSubpath()
      // Per SVG spec, initial `m` at start of path uses (0,0) as origin (cx=0,cy=0)
      cx = isRel ? cx + pair[0] : pair[0]
      cy = isRel ? cy + pair[1] : pair[1]
      sx = cx
      sy = cy
      currentParts = [`M${fmtNum(cx)} ${fmtNum(cy)}`]
      hasDrawCmd = false
      currentClosed = false
      // Subsequent coordinate pairs after M/m are implicit L/l
      cmd = isRel ? 'l' : 'L'
      continue
    }

    // If path started with a draw command after Z without M, start a new subpath at (cx, cy)
    if (!currentParts) {
      sx = cx
      sy = cy
      currentParts = [`M${fmtNum(cx)} ${fmtNum(cy)}`]
      hasDrawCmd = false
      currentClosed = false
    }

    if (upper === 'L') {
      const pair = readNums(2)
      if (!pair) break
      cx = isRel ? cx + pair[0] : pair[0]
      cy = isRel ? cy + pair[1] : pair[1]
      currentParts.push(`L${fmtNum(cx)} ${fmtNum(cy)}`)
      hasDrawCmd = true
    } else if (upper === 'H') {
      const vals = readNums(1)
      if (!vals) break
      cx = isRel ? cx + vals[0] : vals[0]
      currentParts.push(`H${fmtNum(cx)}`)
      hasDrawCmd = true
    } else if (upper === 'V') {
      const vals = readNums(1)
      if (!vals) break
      cy = isRel ? cy + vals[0] : vals[0]
      currentParts.push(`V${fmtNum(cy)}`)
      hasDrawCmd = true
    } else if (upper === 'C') {
      const vals = readNums(6)
      if (!vals) break
      const x1 = isRel ? cx + vals[0] : vals[0]
      const y1 = isRel ? cy + vals[1] : vals[1]
      const x2 = isRel ? cx + vals[2] : vals[2]
      const y2 = isRel ? cy + vals[3] : vals[3]
      const x = isRel ? cx + vals[4] : vals[4]
      const y = isRel ? cy + vals[5] : vals[5]
      cx = x
      cy = y
      currentParts.push(
        `C${fmtNum(x1)} ${fmtNum(y1)} ${fmtNum(x2)} ${fmtNum(y2)} ${fmtNum(x)} ${fmtNum(y)}`,
      )
      hasDrawCmd = true
    } else if (upper === 'S') {
      const vals = readNums(4)
      if (!vals) break
      const x2 = isRel ? cx + vals[0] : vals[0]
      const y2 = isRel ? cy + vals[1] : vals[1]
      const x = isRel ? cx + vals[2] : vals[2]
      const y = isRel ? cy + vals[3] : vals[3]
      cx = x
      cy = y
      currentParts.push(`S${fmtNum(x2)} ${fmtNum(y2)} ${fmtNum(x)} ${fmtNum(y)}`)
      hasDrawCmd = true
    } else if (upper === 'Q') {
      const vals = readNums(4)
      if (!vals) break
      const x1 = isRel ? cx + vals[0] : vals[0]
      const y1 = isRel ? cy + vals[1] : vals[1]
      const x = isRel ? cx + vals[2] : vals[2]
      const y = isRel ? cy + vals[3] : vals[3]
      cx = x
      cy = y
      currentParts.push(`Q${fmtNum(x1)} ${fmtNum(y1)} ${fmtNum(x)} ${fmtNum(y)}`)
      hasDrawCmd = true
    } else if (upper === 'T') {
      const vals = readNums(2)
      if (!vals) break
      const x = isRel ? cx + vals[0] : vals[0]
      const y = isRel ? cy + vals[1] : vals[1]
      cx = x
      cy = y
      currentParts.push(`T${fmtNum(x)} ${fmtNum(y)}`)
      hasDrawCmd = true
    } else if (upper === 'A') {
      const r1 = readNumberAt(d, i)
      if (!r1) break
      const r2 = readNumberAt(d, r1.next)
      if (!r2) break
      const rot = readNumberAt(d, r2.next)
      if (!rot) break
      const laf = readFlagAt(d, rot.next)
      if (!laf) break
      const sf = readFlagAt(d, laf.next)
      if (!sf) break
      const ex = readNumberAt(d, sf.next)
      if (!ex) break
      const ey = readNumberAt(d, ex.next)
      if (!ey) break
      i = ey.next

      const x = isRel ? cx + ex.value : ex.value
      const y = isRel ? cy + ey.value : ey.value
      cx = x
      cy = y
      currentParts.push(
        `A${fmtNum(r1.value)} ${fmtNum(r2.value)} ${fmtNum(rot.value)} ${laf.value} ${sf.value} ${fmtNum(x)} ${fmtNum(y)}`,
      )
      hasDrawCmd = true
    } else {
      break
    }
  }

  flushSubpath()
  return subpaths
}

// ---------- Jump-based sample splitting (pure) ----------

export function computePolylineLength(
  points: Float32Array,
  closed: boolean,
): number {
  const n = points.length >> 1
  if (n < 2) return 0
  let len = 0
  for (let i = 1; i < n; i++) {
    len += Math.hypot(
      points[2 * i] - points[2 * (i - 1)],
      points[2 * i + 1] - points[2 * (i - 1) + 1],
    )
  }
  if (closed) {
    len += Math.hypot(
      points[0] - points[2 * (n - 1)],
      points[1] - points[2 * (n - 1) + 1],
    )
  }
  return len
}

/**
 * Split a sequence of sampled points whenever consecutive samples jump by more
 * than `maxJumpDist` (fallback subpath splitter when `pathSegList` / `d` splitting
 * is unavailable, and safety net for discontinuous samples).
 */
export function splitSamplesByJumps(
  points: Float32Array,
  closed: boolean,
  maxJumpDist: number,
  minArcLength = 1,
): Polyline[] {
  const n = points.length >> 1
  if (n < 2) return []

  const ranges: Array<[number, number]> = []
  let segStart = 0
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(
      points[2 * i] - points[2 * (i - 1)],
      points[2 * i + 1] - points[2 * (i - 1) + 1],
    )
    if (d > maxJumpDist) {
      if (i - segStart >= 2) {
        ranges.push([segStart, i])
      }
      segStart = i
    }
  }
  if (n - segStart >= 2) {
    ranges.push([segStart, n])
  }

  const out: Polyline[] = []
  const isSinglePiece = ranges.length === 1 && ranges[0][0] === 0 && ranges[0][1] === n

  for (const [start, end] of ranges) {
    let count = end - start
    if (count < 2) continue

    const slice = points.slice(start * 2, end * 2)
    const endDist = Math.hypot(
      slice[2 * (count - 1)] - slice[0],
      slice[2 * (count - 1) + 1] - slice[1],
    )
    const pieceClosed = (isSinglePiece && closed) || (count >= 3 && endDist <= maxJumpDist * 0.5)

    // Remove duplicate endpoint if closed so first point is never duplicated
    if (pieceClosed && count > 2 && endDist < 1e-4) {
      count--
    }

    const finalPts = count === slice.length >> 1 ? slice : slice.slice(0, count * 2)
    const length = computePolylineLength(finalPts, pieceClosed)
    if (length >= minArcLength) {
      out.push({
        points: finalPts,
        n: count,
        closed: pieceClosed,
        length,
      })
    }
  }

  return out
}

// ---------- Contour-tree splicing & tour finalization (pure) ----------

/**
 * Convert an open polyline into a closed loop without introducing off-stroke
 * jumps:
 * - If already `closed`, returns a clean deduplicated loop.
 * - If the open path is a "lollipop" (one endpoint meets an interior vertex
 *   within `snapDist`, e.g. a closed body outline with a short tail/beak),
 *   traces the main loop once and backtracks only the short tail.
 * - Otherwise folds the stroke forward and backward (`0..n-1..1`).
 */
export function prepareClosedLoop(poly: Polyline, snapDist: number): Polyline {
  const pts = poly.points
  const n = poly.n

  if (poly.closed || n <= 2) {
    if (
      n > 2 &&
      Math.hypot(pts[2 * (n - 1)] - pts[0], pts[2 * (n - 1) + 1] - pts[1]) < 1e-4
    ) {
      const trimmed = pts.slice(0, (n - 1) * 2)
      return {
        points: trimmed,
        n: n - 1,
        closed: true,
        length: computePolylineLength(trimmed, true),
      }
    }
    return {
      points: pts,
      n,
      closed: true,
      length: poly.closed ? poly.length : computePolylineLength(pts, true),
    }
  }

  const endDist = Math.hypot(
    pts[2 * (n - 1)] - pts[0],
    pts[2 * (n - 1) + 1] - pts[1],
  )
  if (endDist <= snapDist) {
    const trimmed = endDist < 1e-4 ? pts.slice(0, (n - 1) * 2) : pts
    const tn = trimmed.length >> 1
    return {
      points: trimmed,
      n: tn,
      closed: true,
      length: computePolylineLength(trimmed, true),
    }
  }

  // Detect lollipop: end vertex touches an earlier interior vertex k (leaving a short tail 0..k)
  const snapSq = snapDist * snapDist
  const endX = pts[2 * (n - 1)]
  const endY = pts[2 * (n - 1) + 1]
  let bestEndTouch = -1
  let bestEndD2 = snapSq
  const maxTailIdx = Math.floor(n * 0.45)
  for (let k = 1; k <= maxTailIdx; k++) {
    const dx = pts[2 * k] - endX
    const dy = pts[2 * k + 1] - endY
    const d2 = dx * dx + dy * dy
    if (d2 <= bestEndD2) {
      bestEndD2 = d2
      bestEndTouch = k
    }
  }
  if (bestEndTouch >= 1 && n - bestEndTouch >= 3) {
    // Walk 0..n-1 (touches k), then backtrack tail k-1..1 (closes back to 0)
    const outN = n + Math.max(0, bestEndTouch - 1)
    const out = new Float32Array(outN * 2)
    out.set(pts.subarray(0, n * 2), 0)
    let w = n
    for (let k = bestEndTouch - 1; k >= 1; k--) {
      out[2 * w] = pts[2 * k]
      out[2 * w + 1] = pts[2 * k + 1]
      w++
    }
    return {
      points: out,
      n: outN,
      closed: true,
      length: computePolylineLength(out, true),
    }
  }

  // Detect reverse lollipop: start vertex touches a later interior vertex k (tail k..n-1)
  const startX = pts[0]
  const startY = pts[1]
  let bestStartTouch = -1
  let bestStartD2 = snapSq
  const minTailIdx = Math.ceil(n * 0.55)
  for (let k = minTailIdx; k < n - 1; k++) {
    const dx = pts[2 * k] - startX
    const dy = pts[2 * k + 1] - startY
    const d2 = dx * dx + dy * dy
    if (d2 <= bestStartD2) {
      bestStartD2 = d2
      bestStartTouch = k
    }
  }
  if (bestStartTouch >= 2 && bestStartTouch < n - 1) {
    // Walk 0..n-1, then backtrack tail n-2..bestStartTouch+1 (closes back to bestStartTouch ≈ 0)
    const tailExtra = Math.max(0, n - 2 - bestStartTouch)
    const outN = n + tailExtra
    const out = new Float32Array(outN * 2)
    out.set(pts.subarray(0, n * 2), 0)
    let w = n
    for (let k = n - 2; k > bestStartTouch; k--) {
      out[2 * w] = pts[2 * k]
      out[2 * w + 1] = pts[2 * k + 1]
      w++
    }
    return {
      points: out,
      n: outN,
      closed: true,
      length: computePolylineLength(out, true),
    }
  }

  // General open stroke: fold forward and backward so any attachment vertex forms a closed detour
  const outN = 2 * n - 2
  const out = new Float32Array(outN * 2)
  out.set(pts.subarray(0, n * 2), 0)
  let w = n
  for (let k = n - 2; k >= 1; k--) {
    out[2 * w] = pts[2 * k]
    out[2 * w + 1] = pts[2 * k + 1]
    w++
  }
  return {
    points: out,
    n: outN,
    closed: true,
    length: computePolylineLength(out, true),
  }
}

interface LoopBBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

function computeLoopBBox(loop: Polyline): LoopBBox {
  const pts = loop.points
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < loop.n; i++) {
    const x = pts[2 * i]
    const y = pts[2 * i + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  return { minX, minY, maxX, maxY }
}

function bboxDistanceSq(a: LoopBBox, b: LoopBBox): number {
  const dx = a.maxX < b.minX ? b.minX - a.maxX : b.maxX < a.minX ? a.minX - b.maxX : 0
  const dy = a.maxY < b.minY ? b.minY - a.maxY : b.maxY < a.minY ? a.minY - b.maxY : 0
  return dx * dx + dy * dy
}

function findClosestVertexPair(
  a: Polyline,
  b: Polyline,
): { idxA: number; idxB: number; distSq: number } {
  const ptsA = a.points
  const ptsB = b.points
  const nA = a.n
  const nB = b.n

  const strideA = Math.max(1, Math.floor(nA / 128))
  const strideB = Math.max(1, Math.floor(nB / 128))

  // Keep top-4 coarse candidates to avoid missing exact crossings on large loops
  const topA = [-1, -1, -1, -1]
  const topB = [-1, -1, -1, -1]
  const topD2 = [Infinity, Infinity, Infinity, Infinity]

  for (let i = 0; i < nA; i += strideA) {
    const ax = ptsA[2 * i]
    const ay = ptsA[2 * i + 1]
    for (let j = 0; j < nB; j += strideB) {
      const dx = ax - ptsB[2 * j]
      const dy = ay - ptsB[2 * j + 1]
      const d2 = dx * dx + dy * dy
      if (d2 < topD2[3]) {
        let slot = 3
        while (slot > 0 && d2 < topD2[slot - 1]) {
          topD2[slot] = topD2[slot - 1]
          topA[slot] = topA[slot - 1]
          topB[slot] = topB[slot - 1]
          slot--
        }
        topD2[slot] = d2
        topA[slot] = i
        topB[slot] = j
      }
    }
  }

  let bestA = topA[0] >= 0 ? topA[0] : 0
  let bestB = topB[0] >= 0 ? topB[0] : 0
  let bestD2 = topD2[0]

  if (strideA === 1 && strideB === 1) {
    return { idxA: bestA, idxB: bestB, distSq: bestD2 }
  }

  // Refine around each top coarse candidate
  const winA = strideA + 2
  const winB = strideB + 2
  for (let c = 0; c < 4; c++) {
    if (topA[c] < 0) continue
    const ca = topA[c]
    const cb = topB[c]
    for (let da = -winA; da <= winA; da++) {
      const i = ((ca + da) % nA + nA) % nA
      const ax = ptsA[2 * i]
      const ay = ptsA[2 * i + 1]
      for (let db = -winB; db <= winB; db++) {
        const j = ((cb + db) % nB + nB) % nB
        const dx = ax - ptsB[2 * j]
        const dy = ay - ptsB[2 * j + 1]
        const d2 = dx * dx + dy * dy
        if (d2 < bestD2) {
          bestD2 = d2
          bestA = i
          bestB = j
        }
      }
    }
  }

  return { idxA: bestA, idxB: bestB, distSq: bestD2 }
}

interface SpliceChild {
  childIdx: number
  parentVert: number
  childVert: number
  bridgeDist: number
}

/**
 * Connect contours into ONE closed tour via Euclidean MST + hierarchical
 * intersection/closest-point splicing. Intersecting or touching shapes splice
 * with ~0 connector jump; disconnected islands splice via shortest out-and-back
 * bridges counted honestly in `connectorLength`.
 */
export function buildSplicedClosedTour(
  polylines: Polyline[],
  snapDist = 4,
): TourResult {
  const m = polylines.length
  if (m === 0) {
    return {
      points: new Float32Array(0),
      n: 0,
      contourLength: 0,
      connectorLength: 0,
      connectorLengthRatio: 0,
    }
  }

  const loops = polylines.map((p) => prepareClosedLoop(p, snapDist))
  if (m === 1) {
    return {
      points: new Float32Array(loops[0].points),
      n: loops[0].n,
      contourLength: loops[0].length,
      connectorLength: 0,
      connectorLengthRatio: 0,
    }
  }

  // Root the MST at the longest loop
  let root = 0
  let maxLen = -1
  for (let i = 0; i < m; i++) {
    if (loops[i].length > maxLen) {
      maxLen = loops[i].length
      root = i
    }
  }

  const bboxes = loops.map(computeLoopBBox)
  const inTree = new Uint8Array(m)
  const bestD2 = new Float64Array(m).fill(Infinity)
  const bestParent = new Int32Array(m).fill(-1)
  const bestParentVert = new Int32Array(m)
  const bestChildVert = new Int32Array(m)

  inTree[root] = 1
  const updateFrom = (u: number): void => {
    const loopU = loops[u]
    const boxU = bboxes[u]
    for (let v = 0; v < m; v++) {
      if (inTree[v] !== 0) continue
      if (bboxDistanceSq(boxU, bboxes[v]) >= bestD2[v]) continue
      const pair = findClosestVertexPair(loopU, loops[v])
      if (pair.distSq < bestD2[v]) {
        bestD2[v] = pair.distSq
        bestParent[v] = u
        bestParentVert[v] = pair.idxA
        bestChildVert[v] = pair.idxB
      }
    }
  }

  updateFrom(root)

  const children: SpliceChild[][] = Array.from({ length: m }, () => [])
  let connectorLength = 0

  for (let step = 1; step < m; step++) {
    let next = -1
    let minD2 = Infinity
    for (let v = 0; v < m; v++) {
      if (inTree[v] === 0 && bestD2[v] < minD2) {
        minD2 = bestD2[v]
        next = v
      }
    }
    if (next === -1) break

    inTree[next] = 1
    const parent = bestParent[next]
    const bridgeDist = Math.sqrt(minD2)
    children[parent].push({
      childIdx: next,
      parentVert: bestParentVert[next],
      childVert: bestChildVert[next],
      bridgeDist,
    })
    connectorLength += 2 * bridgeDist
    updateFrom(next)
  }

  // Estimate upper bound on emitted vertices
  let totalVertsCap = 0
  let contourLength = 0
  for (let i = 0; i < m; i++) {
    totalVertsCap += loops[i].n + 2 * children[i].length + 2
    contourLength += loops[i].length
  }

  const buf = new Float32Array(totalVertsCap * 2)
  let outVerts = 0
  let lastX = NaN
  let lastY = NaN

  const pushPoint = (x: number, y: number): void => {
    if (outVerts > 0 && Math.abs(x - lastX) < 1e-6 && Math.abs(y - lastY) < 1e-6) {
      return
    }
    buf[2 * outVerts] = x
    buf[2 * outVerts + 1] = y
    outVerts++
    lastX = x
    lastY = y
  }

  const emitLoop = (idx: number, entryVert: number, closeBack: boolean): void => {
    const loop = loops[idx]
    const pts = loop.points
    const n = loop.n
    const kids = children[idx]

    // Group children by vertex index for O(1) lookup while walking the loop
    let kidsByVert: Map<number, SpliceChild[]> | null = null
    if (kids.length > 0) {
      kidsByVert = new Map()
      for (const k of kids) {
        const list = kidsByVert.get(k.parentVert)
        if (list) list.push(k)
        else kidsByVert.set(k.parentVert, [k])
      }
    }

    for (let step = 0; step < n; step++) {
      const v = (entryVert + step) % n
      const vx = pts[2 * v]
      const vy = pts[2 * v + 1]
      pushPoint(vx, vy)

      const attached = kidsByVert?.get(v)
      if (attached) {
        for (const c of attached) {
          emitLoop(c.childIdx, c.childVert, true)
          pushPoint(vx, vy)
        }
      }
    }

    if (closeBack) {
      pushPoint(pts[2 * entryVert], pts[2 * entryVert + 1])
    }
  }

  emitLoop(root, 0, false)

  // Avoid duplicating first vertex at the end (implicit closure)
  if (
    outVerts > 2 &&
    Math.abs(buf[2 * (outVerts - 1)] - buf[0]) < 1e-6 &&
    Math.abs(buf[2 * (outVerts - 1) + 1] - buf[1]) < 1e-6
  ) {
    outVerts--
  }

  const points = buf.subarray(0, outVerts * 2)
  const totalLen = contourLength + connectorLength
  return {
    points,
    n: outVerts,
    contourLength,
    connectorLength,
    connectorLengthRatio: totalLen > 0 ? connectorLength / totalLen : 0,
  }
}

/**
 * Pure polylines -> closed tour -> resample -> normalize pipeline for vector
 * tracing. Reuses `buildClosedTour`, `computeContentBox`, `resampleClosedTour`,
 * and `normalizePath` from the trace module, and applies contour-tree splicing
 * when it yields a lower connector ratio.
 */
export function finalizeVectorPolylines(
  polylines: Polyline[],
  svgWidth: number,
  svgHeight: number,
  sampleCount: number,
): VectorPureResult {
  if (polylines.length === 0) {
    throw new TraceError('No vector geometry found in SVG', ['empty'])
  }

  const nSamples = Math.max(4, Math.round(sampleCount || 262144))
  let tour = buildClosedTour(polylines, { timeBudgetMs: 300 })

  if (tour.connectorLengthRatio > 0.02 || (polylines.length === 1 && !polylines[0].closed)) {
    const snapDist = Math.max(2, Math.max(svgWidth, svgHeight) / 512)
    const spliced = buildSplicedClosedTour(polylines, snapDist)
    if (spliced.n >= 2 && spliced.connectorLengthRatio < tour.connectorLengthRatio) {
      tour = spliced
    }
  }

  // Compute integer-snapped content box without clipping out-of-viewport geometry
  const rawBox = computeContentBox(tour.points)
  const fitsViewport =
    rawBox.minX >= 0 &&
    rawBox.minY >= 0 &&
    rawBox.maxX <= svgWidth &&
    rawBox.maxY <= svgHeight

  let box: ContentBox
  if (fitsViewport) {
    box = computeContentBox(tour.points, svgWidth, svgHeight)
  } else {
    let minX = Math.floor(rawBox.minX)
    let minY = Math.floor(rawBox.minY)
    let maxX = Math.ceil(rawBox.maxX)
    let maxY = Math.ceil(rawBox.maxY)
    if (maxX <= minX) maxX = minX + 1
    if (maxY <= minY) maxY = minY + 1
    box = { minX, minY, maxX, maxY }
  }

  const resampled = resampleClosedTour(tour.points, nSamples)
  const { path, aspect } = normalizePath(resampled, box)

  const warnings: TraceWarning[] = []
  if (
    tour.connectorLengthRatio > 0.35 ||
    (polylines.length > 40 && tour.connectorLengthRatio > 0.22)
  ) {
    warnings.push('many-jumps')
  }

  return {
    path,
    box,
    aspect,
    contourCount: polylines.length,
    connectorLengthRatio: tour.connectorLengthRatio,
    warnings,
  }
}

// ---------- DOM SVG Sampling & Ghost Rendering ----------

interface LegacyPathSeg {
  pathSegTypeAsLetter: string
  x?: number
  y?: number
  x1?: number
  y1?: number
  x2?: number
  y2?: number
  r1?: number
  r2?: number
  angle?: number
  largeArcFlag?: boolean
  sweepFlag?: boolean
}

interface LegacyPathSegList {
  numberOfItems: number
  getItem(index: number): LegacyPathSeg
}

function serializePathSegList(segList: LegacyPathSegList): string {
  const parts: string[] = []
  for (let i = 0; i < segList.numberOfItems; i++) {
    const seg = segList.getItem(i)
    const t = seg.pathSegTypeAsLetter
    const u = t.toUpperCase()
    if (u === 'Z') {
      parts.push(t)
    } else if (u === 'H') {
      parts.push(`${t}${fmtNum(seg.x ?? 0)}`)
    } else if (u === 'V') {
      parts.push(`${t}${fmtNum(seg.y ?? 0)}`)
    } else if (u === 'M' || u === 'L' || u === 'T') {
      parts.push(`${t}${fmtNum(seg.x ?? 0)} ${fmtNum(seg.y ?? 0)}`)
    } else if (u === 'Q') {
      parts.push(
        `${t}${fmtNum(seg.x1 ?? 0)} ${fmtNum(seg.y1 ?? 0)} ${fmtNum(seg.x ?? 0)} ${fmtNum(seg.y ?? 0)}`,
      )
    } else if (u === 'S') {
      parts.push(
        `${t}${fmtNum(seg.x2 ?? 0)} ${fmtNum(seg.y2 ?? 0)} ${fmtNum(seg.x ?? 0)} ${fmtNum(seg.y ?? 0)}`,
      )
    } else if (u === 'C') {
      parts.push(
        `${t}${fmtNum(seg.x1 ?? 0)} ${fmtNum(seg.y1 ?? 0)} ${fmtNum(seg.x2 ?? 0)} ${fmtNum(seg.y2 ?? 0)} ${fmtNum(seg.x ?? 0)} ${fmtNum(seg.y ?? 0)}`,
      )
    } else if (u === 'A') {
      parts.push(
        `${t}${fmtNum(seg.r1 ?? 0)} ${fmtNum(seg.r2 ?? 0)} ${fmtNum(seg.angle ?? 0)} ${seg.largeArcFlag ? 1 : 0} ${seg.sweepFlag ? 1 : 0} ${fmtNum(seg.x ?? 0)} ${fmtNum(seg.y ?? 0)}`,
      )
    }
  }
  return parts.join(' ')
}

function expandInternalUseElements(root: SVGSVGElement): void {
  let expansions = 0

  const expandPass = (depth: number): void => {
    if (depth >= MAX_USE_DEPTH || expansions >= MAX_USE_EXPANSIONS) return
    const uses = Array.from(root.querySelectorAll('use'))
    let replacedAny = false

    for (const useEl of uses) {
      if (expansions >= MAX_USE_EXPANSIONS) break
      if (useEl.closest(NON_RENDERED_ANCESTORS)) continue

      const href =
        useEl.getAttribute('href') ??
        useEl.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
      if (!href || !isSafeInternalHref(href)) continue

      const targetId = href.slice(1)
      let target: Element | null = null
      try {
        target = root.querySelector(`[id="${CSS.escape(targetId)}"]`)
      } catch {
        target = root.getElementById?.(targetId) ?? null
      }
      if (!target || target === root || target.contains(useEl)) continue

      const wrapper = document.createElementNS(SVG_NS, 'g')
      for (const attr of Array.from(useEl.attributes)) {
        const local = attr.localName.toLowerCase()
        if (local === 'href' || local === 'x' || local === 'y' || local === 'width' || local === 'height' || local === 'id') {
          continue
        }
        wrapper.setAttribute(attr.name, attr.value)
      }

      const ux = parseSvgLength(useEl.getAttribute('x')) ?? Number.parseFloat(useEl.getAttribute('x') ?? '0')
      const uy = parseSvgLength(useEl.getAttribute('y')) ?? Number.parseFloat(useEl.getAttribute('y') ?? '0')
      if ((Number.isFinite(ux) && ux !== 0) || (Number.isFinite(uy) && uy !== 0)) {
        const existingTf = wrapper.getAttribute('transform') ?? ''
        const tx = Number.isFinite(ux) ? ux : 0
        const ty = Number.isFinite(uy) ? uy : 0
        wrapper.setAttribute(
          'transform',
          existingTf ? `${existingTf} translate(${tx} ${ty})` : `translate(${tx} ${ty})`,
        )
      }

      let clone: Element
      if (target.localName.toLowerCase() === 'symbol') {
        const nestedSvg = document.createElementNS(SVG_NS, 'svg')
        const vb = target.getAttribute('viewBox')
        if (vb) nestedSvg.setAttribute('viewBox', vb)
        const w = useEl.getAttribute('width') ?? target.getAttribute('width')
        const h = useEl.getAttribute('height') ?? target.getAttribute('height')
        if (w) nestedSvg.setAttribute('width', w)
        if (h) nestedSvg.setAttribute('height', h)
        for (const child of Array.from(target.children)) {
          nestedSvg.appendChild(child.cloneNode(true))
        }
        clone = nestedSvg
      } else {
        clone = target.cloneNode(true) as Element
      }

      clone.removeAttribute('id')
      for (const desc of Array.from(clone.querySelectorAll('[id]'))) {
        desc.removeAttribute('id')
      }

      wrapper.appendChild(clone)
      useEl.replaceWith(wrapper)
      expansions++
      replacedAny = true
    }

    if (replacedAny) {
      expandPass(depth + 1)
    }
  }

  expandPass(0)
}

export function isZeroAlphaColor(color: string): boolean {
  const trimmed = color.trim().toLowerCase()
  if (trimmed === 'none' || trimmed === 'transparent' || trimmed === '') return true
  const slashAlpha = /\/\s*([0-9.]+%?)\s*\)$/.exec(trimmed)
  if (slashAlpha) {
    const raw = slashAlpha[1]
    const val = raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw)
    return Number.isFinite(val) && val <= 0
  }
  const rgba4 = /^rgba\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*([0-9.]+%?)\s*\)$/.exec(trimmed)
  if (rgba4) {
    const raw = rgba4[1]
    const val = raw.endsWith('%') ? Number.parseFloat(raw) / 100 : Number.parseFloat(raw)
    return Number.isFinite(val) && val <= 0
  }
  return false
}

function isElementVisible(
  el: SVGGeometryElement,
  root: SVGSVGElement,
): { visible: boolean; hasStroke: boolean; hasFill: boolean } {
  if (el.closest(NON_RENDERED_ANCESTORS)) {
    return { visible: false, hasStroke: false, hasFill: false }
  }

  // Check ancestors up to rootSvg for display:none or opacity:0
  let cur: Element | null = el
  while (cur && cur !== root) {
    const displayAttr = cur.getAttribute('display')?.trim().toLowerCase()
    if (displayAttr === 'none') {
      return { visible: false, hasStroke: false, hasFill: false }
    }
    const cs = getComputedStyle(cur)
    if (cs.display === 'none') {
      return { visible: false, hasStroke: false, hasFill: false }
    }
    const op = Number.parseFloat(cs.opacity)
    if (Number.isFinite(op) && op <= 0) {
      return { visible: false, hasStroke: false, hasFill: false }
    }
    cur = cur.parentElement
  }

  const visAttr = el.getAttribute('visibility')?.trim().toLowerCase()
  const cs = getComputedStyle(el)
  if (
    visAttr === 'hidden' ||
    visAttr === 'collapse' ||
    cs.visibility === 'hidden' ||
    cs.visibility === 'collapse'
  ) {
    return { visible: false, hasStroke: false, hasFill: false }
  }

  const strokeWidth = Number.parseFloat(cs.strokeWidth)
  const strokeOpacity = Number.parseFloat(cs.strokeOpacity)
  const fillOpacity = Number.parseFloat(cs.fillOpacity)

  const hasStroke =
    !isZeroAlphaColor(cs.stroke) &&
    (!Number.isFinite(strokeWidth) || strokeWidth > 0) &&
    (!Number.isFinite(strokeOpacity) || strokeOpacity > 0)

  const tag = el.localName.toLowerCase()
  const hasFill =
    tag !== 'line' &&
    !isZeroAlphaColor(cs.fill) &&
    (!Number.isFinite(fillOpacity) || fillOpacity > 0)

  return {
    visible: hasStroke || hasFill,
    hasStroke,
    hasFill,
  }
}

function getElementToViewportMatrix(
  el: SVGGeometryElement,
  rootRect: DOMRect,
): { a: number; b: number; c: number; d: number; e: number; f: number } {
  const screenCtm = el.getScreenCTM()
  if (screenCtm) {
    return {
      a: screenCtm.a,
      b: screenCtm.b,
      c: screenCtm.c,
      d: screenCtm.d,
      e: screenCtm.e - rootRect.left,
      f: screenCtm.f - rootRect.top,
    }
  }
  const ctm = el.getCTM()
  if (ctm) {
    return { a: ctm.a, b: ctm.b, c: ctm.c, d: ctm.d, e: ctm.e, f: ctm.f }
  }
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
}

/** Px per unit of an element's coordinates, along its more stretched axis. */
function matrixScale(m: { a: number; b: number; c: number; d: number }): number {
  return Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d), 1e-6)
}

/** Samples an element the browser has to measure (circles, rects, ...). */
function elementSampler(el: SVGGeometryElement): PathSampler | null {
  try {
    return { length: el.getTotalLength(), at: (distance) => el.getPointAtLength(distance) }
  } catch {
    return null
  }
}

/** Vertices of a <polyline> or <polygon>, closed for the latter. */
function polyPoints(el: SVGGeometryElement, closed: boolean): number[] {
  const raw = el.getAttribute('points') ?? ''
  const points: number[] = []
  let pos = 0
  for (let r = readNumberAt(raw, pos); r; r = readNumberAt(raw, pos)) {
    points.push(r.value)
    pos = r.next
  }
  if (points.length % 2) points.pop()
  if (closed && points.length) points.push(points[0], points[1])
  return points
}

/** Call often; it lets the page draw and respond once it has been busy a while. */
function createPauser(signal?: AbortSignal): () => Promise<void> {
  let since = performance.now()
  return async () => {
    if (performance.now() - since < MAX_BUSY_MS) return
    await new Promise((resolve) => setTimeout(resolve))
    checkAborted(signal)
    since = performance.now()
  }
}

function sampleSingleGeometry(
  sampler: PathSampler | null,
  matrix: { a: number; b: number; c: number; d: number; e: number; f: number },
  isClosed: boolean,
  remainingSampleBudget: number,
): { polylines: Polyline[]; samplesUsed: number } {
  const totalLen = sampler?.length ?? 0
  if (!sampler || !Number.isFinite(totalLen) || totalLen <= 1e-6) {
    return { polylines: [], samplesUsed: 0 }
  }

  const ctmScale = matrixScale(matrix)
  const approxScreenLen = totalLen * ctmScale
  if (approxScreenLen < 0.5) {
    return { polylines: [], samplesUsed: 0 }
  }

  const maxAllowed = Math.max(
    4,
    Math.min(MAX_SAMPLES_PER_SUBPATH, remainingSampleBudget),
  )
  const desiredSteps = Math.max(
    isClosed ? 16 : 2,
    Math.ceil(approxScreenLen / TARGET_STEP_PX),
  )
  const steps = Math.min(desiredSteps, maxAllowed - (isClosed ? 0 : 1))
  const count = isClosed ? steps : steps + 1
  if (count < 2) {
    return { polylines: [], samplesUsed: 0 }
  }

  const pts = new Float32Array(count * 2)
  for (let i = 0; i < count; i++) {
    const dist = isClosed
      ? (i / steps) * totalLen
      : i === steps
        ? totalLen
        : (i / steps) * totalLen
    const p = sampler.at(dist)
    pts[2 * i] = matrix.a * p.x + matrix.c * p.y + matrix.e
    pts[2 * i + 1] = matrix.b * p.x + matrix.d * p.y + matrix.f
  }

  const effectiveStep = approxScreenLen / Math.max(1, steps)
  const maxJumpDist = Math.max(4 * effectiveStep, 4 * TARGET_STEP_PX)
  const polylines = splitSamplesByJumps(pts, isClosed, maxJumpDist, 1)
  return { polylines, samplesUsed: count }
}

async function sampleGeometryElement(
  el: SVGGeometryElement,
  rootRect: DOMRect,
  remainingSampleBudget: number,
  pause: () => Promise<void>,
): Promise<{ polylines: Polyline[]; samplesUsed: number }> {
  const tag = el.localName.toLowerCase()
  const matrix = getElementToViewportMatrix(el, rootRect)

  if (tag === 'path') {
    const pathEl = el as SVGPathElement & { pathSegList?: LegacyPathSegList }
    const rawD =
      pathEl.pathSegList && pathEl.pathSegList.numberOfItems > 0
        ? serializePathSegList(pathEl.pathSegList)
        : pathEl.getAttribute('d') ?? ''

    if (!rawD.trim()) {
      return { polylines: [], samplesUsed: 0 }
    }

    const subpaths = splitSvgPathData(rawD)
    if (subpaths.length === 0) {
      return sampleSingleGeometry(elementSampler(el), matrix, false, remainingSampleBudget)
    }

    const out: Polyline[] = []
    let used = 0
    for (const sub of subpaths) {
      if (remainingSampleBudget - used < 4) break
      const res = sampleSingleGeometry(polylineSampler(flattenPath(sub.d, matrixScale(matrix))), matrix, sub.closed, remainingSampleBudget - used)
      used += res.samplesUsed
      for (const p of res.polylines) out.push(p)
      await pause()
    }
    return { polylines: out, samplesUsed: used }
  }

  const isClosed = CLOSED_SHAPE_TAGS.has(tag)
  const sampler = tag === 'polyline' || tag === 'polygon' ? polylineSampler(polyPoints(el, isClosed)) : elementSampler(el)
  return sampleSingleGeometry(sampler, matrix, isClosed, remainingSampleBudget)
}

function isBackdropRect(
  el: SVGGeometryElement,
  hasStroke: boolean,
  polylines: Polyline[],
  svgWidth: number,
  svgHeight: number,
): boolean {
  if (hasStroke || el.localName.toLowerCase() !== 'rect' || polylines.length === 0) {
    return false
  }
  const rx = Number.parseFloat(el.getAttribute('rx') ?? '0')
  const ry = Number.parseFloat(el.getAttribute('ry') ?? '0')
  if ((Number.isFinite(rx) && rx > 0) || (Number.isFinite(ry) && ry > 0)) {
    return false
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const poly of polylines) {
    for (let i = 0; i < poly.n; i++) {
      const x = poly.points[2 * i]
      const y = poly.points[2 * i + 1]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }

  const tolX = svgWidth * 0.025
  const tolY = svgHeight * 0.025
  return (
    minX <= tolX &&
    minY <= tolY &&
    maxX >= svgWidth - tolX &&
    maxY >= svgHeight - tolY
  )
}

async function renderSvgGhost(
  sanitizedSvgMarkup: string,
  svgWidth: number,
  svgHeight: number,
  box: ContentBox,
  options: TraceOptions,
  signal?: AbortSignal,
): Promise<ImageBitmap> {
  checkAborted(signal)

  const boxW = Math.max(1, box.maxX - box.minX)
  const boxH = Math.max(1, box.maxY - box.minY)
  const maxGhostSide = Math.max(64, Math.round(options.maxSize || 768))
  const scale = Math.min(1, maxGhostSide / Math.max(boxW, boxH))
  const ghostW = Math.max(1, Math.round(boxW * scale))
  const ghostH = Math.max(1, Math.round(boxH * scale))

  const blob = new Blob([sanitizedSvgMarkup], { type: 'image/svg+xml' })
  const url = URL.createObjectURL(blob)

  try {
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    await img.decode()
    checkAborted(signal)

    const canvas = document.createElement('canvas')
    canvas.width = ghostW
    canvas.height = ghostH
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) {
      throw new Error('Could not acquire 2D context for SVG ghost.')
    }

    ctx.fillStyle = options.invert ? '#000000' : '#ffffff'
    ctx.fillRect(0, 0, ghostW, ghostH)

    const sx = ghostW / boxW
    const sy = ghostH / boxH
    ctx.drawImage(
      img,
      -box.minX * sx,
      -box.minY * sy,
      svgWidth * sx,
      svgHeight * sy,
    )

    const imgData = ctx.getImageData(0, 0, ghostW, ghostH)
    const gray = rgbaToGrayscale(imgData.data, ghostW, ghostH)
    const ghostRgba = new Uint8ClampedArray(ghostW * ghostH * 4)
    for (let i = 0; i < gray.length; i++) {
      const g = gray[i]
      const o = i << 2
      ghostRgba[o] = g
      ghostRgba[o + 1] = g
      ghostRgba[o + 2] = g
      ghostRgba[o + 3] = 255
    }

    const ghostImageData = new ImageData(ghostRgba, ghostW, ghostH)
    const bitmap = await createImageBitmap(ghostImageData)
    if (signal?.aborted) {
      bitmap.close()
      throw createAbortError()
    }
    return bitmap
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Trace an SVG Blob directly from its vector geometry on the main thread.
 * Sanitizes before mounting offscreen, samples visible `SVGGeometryElement`s
 * in 2048px screen space, connects contours into one closed normalized path,
 * and rasterizes a content-cropped grayscale ghost aligned to the same box.
 */
export async function traceSvgVector(
  blob: Blob,
  options: TraceOptions,
  signal?: AbortSignal,
  onProgress?: (p: number, stage: string) => void,
): Promise<TraceResult> {
  checkAborted(signal)

  if (typeof DOMParser === 'undefined' || typeof document === 'undefined' || !document.body) {
    throw new Error('Vector SVG tracing requires a browser DOM.')
  }

  onProgress?.(0.05, 'decode')
  const rawText = await blob.text()
  checkAborted(signal)

  const sanitizedText = sanitizeSvgString(rawText)
  const doc = new DOMParser().parseFromString(sanitizedText, 'image/svg+xml')
  const parserError = doc.querySelector('parsererror')
  if (parserError) {
    throw new TraceError('Failed to parse SVG document.', ['empty'])
  }

  const rootEl = doc.documentElement
  if (!rootEl || rootEl.localName.toLowerCase() !== 'svg') {
    throw new TraceError('Root element is not an <svg>.', ['empty'])
  }

  // Track non-geometry visual elements (e.g. <text>, embedded <image>) before
  // sanitization strips <image>, so a text/image-only SVG with a background
  // <rect> falls back to raster tracing rather than tracing only the backdrop.
  const hasNonGeometryVisual = rootEl.querySelector('text, image') !== null

  const svg = document.importNode(rootEl, true) as unknown as SVGSVGElement
  sanitizeSvgElement(svg)
  expandInternalUseElements(svg)

  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText =
    'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none;z-index:-1;'
  // Mount inside a closed shadow root: uploaded <style> rules can't reach the app document.
  const mount: ShadowRoot = host.attachShadow({ mode: 'closed' })

  let svgWidth = TARGET_LONGEST_SIDE
  let svgHeight = TARGET_LONGEST_SIDE
  let serializedSvgForGhost = ''
  const sampledGroups: Array<{ polylines: Polyline[]; backdrop: boolean }> = []

  try {
    let resolved = resolveSvgViewport(
      {
        viewBox: svg.getAttribute('viewBox'),
        width: svg.getAttribute('width'),
        height: svg.getAttribute('height'),
      },
      TARGET_LONGEST_SIDE,
    )

    if (resolved) {
      svgWidth = resolved.width
      svgHeight = resolved.height
      if (!resolved.viewBox) {
        svg.setAttribute('viewBox', `0 0 ${resolved.sourceWidth} ${resolved.sourceHeight}`)
      }
      svg.setAttribute('width', String(svgWidth))
      svg.setAttribute('height', String(svgHeight))
      svg.style.width = `${svgWidth}px`
      svg.style.height = `${svgHeight}px`
      svg.style.display = 'block'
      mount.appendChild(svg)
      document.body.appendChild(host)
    } else {
      // No viewBox and no explicit dimensions: mount first to measure getBBox()
      svg.setAttribute('width', String(TARGET_LONGEST_SIDE))
      svg.setAttribute('height', String(TARGET_LONGEST_SIDE))
      svg.style.display = 'block'
      mount.appendChild(svg)
      document.body.appendChild(host)

      const bb = svg.getBBox()
      if (bb.width <= 0 || bb.height <= 0) {
        throw new TraceError('SVG has empty bounding box.', ['empty'])
      }
      const scale = TARGET_LONGEST_SIDE / Math.max(bb.width, bb.height)
      svgWidth = Math.max(1, Math.round(bb.width * scale))
      svgHeight = Math.max(1, Math.round(bb.height * scale))
      svg.setAttribute('viewBox', `${bb.x} ${bb.y} ${bb.width} ${bb.height}`)
      svg.setAttribute('width', String(svgWidth))
      svg.setAttribute('height', String(svgHeight))
      svg.style.width = `${svgWidth}px`
      svg.style.height = `${svgHeight}px`
      resolved = {
        width: svgWidth,
        height: svgHeight,
        sourceWidth: bb.width,
        sourceHeight: bb.height,
        viewBox: { x: bb.x, y: bb.y, width: bb.width, height: bb.height },
      }
    }

    // Ensure xmlns is set so standalone serialization renders cleanly into <img>
    if (!svg.getAttribute('xmlns')) {
      svg.setAttribute('xmlns', SVG_NS)
    }
    serializedSvgForGhost = new XMLSerializer().serializeToString(svg)

    onProgress?.(0.25, 'sample')
    const rootRect = svg.getBoundingClientRect()
    const geomEls = Array.from(svg.querySelectorAll(GEOMETRY_SELECTOR))
    let remainingBudget = MAX_TOTAL_SAMPLES
    const pause = createPauser(signal)

    for (let i = 0; i < geomEls.length; i++) {
      await pause()
      if (remainingBudget < 4) {
        // Never silently drop geometry: let the caller fall back to raster tracing.
        throw new Error('SVG too complex for vector sampling')
      }

      const el = geomEls[i] as SVGGeometryElement
      if (typeof el.getTotalLength !== 'function' || typeof el.getPointAtLength !== 'function') {
        continue
      }

      const vis = isElementVisible(el, svg)
      if (!vis.visible) continue

      const { polylines, samplesUsed } = await sampleGeometryElement(
        el,
        rootRect,
        remainingBudget,
        pause,
      )
      remainingBudget -= samplesUsed
      if (polylines.length === 0) continue

      const backdrop = isBackdropRect(
        el,
        vis.hasStroke,
        polylines,
        svgWidth,
        svgHeight,
      )
      sampledGroups.push({ polylines, backdrop })
    }
  } finally {
    host.remove()
  }

  checkAborted(signal)

  const hasNonBackdrop = sampledGroups.some((g) => !g.backdrop)
  const dropBackdrops = hasNonBackdrop || hasNonGeometryVisual
  const polylines: Polyline[] = []
  for (const group of sampledGroups) {
    if (dropBackdrops && group.backdrop) continue
    for (const poly of group.polylines) {
      polylines.push(poly)
    }
  }

  if (polylines.length === 0) {
    throw new TraceError('No visible vector geometry found in SVG.', ['empty'])
  }

  onProgress?.(0.75, 'tour')
  const pure = finalizeVectorPolylines(
    polylines,
    svgWidth,
    svgHeight,
    options.sampleCount,
  )
  checkAborted(signal)

  onProgress?.(0.95, 'ghost')
  const ghost = await renderSvgGhost(
    serializedSvgForGhost,
    svgWidth,
    svgHeight,
    pure.box,
    options,
    signal,
  )

  onProgress?.(1, 'done')
  return {
    path: pure.path,
    ghost,
    aspect: pure.aspect,
    mode: 'lineart',
    contourCount: pure.contourCount,
    connectorLengthRatio: pure.connectorLengthRatio,
    warnings: pure.warnings,
  }
}

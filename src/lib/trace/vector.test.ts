import { describe, expect, it } from 'vitest'
import { TraceError } from './pipeline'
import type { Polyline } from './polylines'
import {
  buildSplicedClosedTour,
  computePolylineLength,
  finalizeVectorPolylines,
  isSafeInternalHref,
  isZeroAlphaColor,
  parseSvgLength,
  parseViewBox,
  prepareClosedLoop,
  resolveSvgViewport,
  sanitizeCssText,
  sanitizeSvgString,
  splitSamplesByJumps,
  splitSvgPathData,
} from './vector'

function makeCirclePoly(
  cx: number,
  cy: number,
  r: number,
  n = 128,
): Polyline {
  const pts = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2
    pts[2 * i] = cx + Math.cos(a) * r
    pts[2 * i + 1] = cy + Math.sin(a) * r
  }
  return {
    points: pts,
    n,
    closed: true,
    length: computePolylineLength(pts, true),
  }
}

function makeLinePoly(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  steps = 40,
): Polyline {
  const n = steps + 1
  const pts = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    const t = i / steps
    pts[2 * i] = x0 + (x1 - x0) * t
    pts[2 * i + 1] = y0 + (y1 - y0) * t
  }
  return {
    points: pts,
    n,
    closed: false,
    length: computePolylineLength(pts, false),
  }
}

describe('SVG sanitization', () => {
  it('strips <script>, <foreignObject>, DOCTYPE/ENTITY, and nested obfuscated tags', () => {
    const malicious = `
      <!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="window.__xss = 1">
        <script>window.__xss = 2</script>
        <SCRIPT type="text/javascript">alert(1)</SCRIPT>
        <scr<script>ipt>alert(2)</scr</script>ipt>
        <foreignObject width="100" height="100">
          <body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="window.__xss=3"/></body>
        </foreignObject>
        <iframe src="https://evil.example"></iframe>
        <circle cx="50" cy="50" r="40" stroke="#000" fill="none" onclick="alert(3)" onmouseover=alert(4) />
      </svg>
    `
    const clean = sanitizeSvgString(malicious)
    expect(clean.toLowerCase()).not.toContain('<script')
    expect(clean.toLowerCase()).not.toContain('foreignobject')
    expect(clean.toLowerCase()).not.toContain('<iframe')
    expect(clean.toLowerCase()).not.toContain('<!doctype')
    expect(clean.toLowerCase()).not.toContain('<!entity')
    expect(clean.toLowerCase()).not.toContain('onload')
    expect(clean.toLowerCase()).not.toContain('onclick')
    expect(clean.toLowerCase()).not.toContain('onmouseover')
    expect(clean.toLowerCase()).not.toContain('onerror')
    expect(clean).toContain('<circle')
    expect(clean).toContain('r="40"')
  })

  it('blocks external href/xlink:href/src while preserving safe internal #id references', () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
        <defs><path id="p1" d="M0 0 L10 10" /></defs>
        <use href="#p1" />
        <use xlink:href="#p1" />
        <use href="https://evil.example/a.svg#p1" />
        <use xlink:href="http://evil.example/b.svg#p1" />
        <use href="//evil.example/c.svg" />
        <a href="javascript:alert(1)"><circle cx="10" cy="10" r="5" /></a>
        <use href="&#x6a;avascript:alert(1)" />
        <image href="data:image/svg+xml,<svg onload=alert(1)/>" src="https://evil.example/x.png" />
      </svg>
    `
    const clean = sanitizeSvgString(svg)
    expect(clean).toContain('href="#p1"')
    expect(clean).toContain('xlink:href="#p1"')
    expect(clean).not.toContain('evil.example')
    expect(clean.toLowerCase()).not.toContain('javascript:')
    expect(clean).not.toContain('data:image')
    expect(isSafeInternalHref('#grad-1')).toBe(true)
    expect(isSafeInternalHref('https://example.com/#id')).toBe(false)
    expect(isSafeInternalHref('javascript:alert(1)')).toBe(false)
    expect(isSafeInternalHref('#')).toBe(false)
  })

  it('strips @import and external url(...) from CSS while keeping url(#id) and safe rules', () => {
    const css = `
      @import url("https://evil.example/leak.css");
      .line { stroke: #111; fill: url(#myGrad); background: url('https://evil.example/bg.png'); }
      .bad { filter: url(http://evil.example/f.svg#x); width: expression(alert(1)); }
    `
    const clean = sanitizeCssText(css)
    expect(clean.toLowerCase()).not.toContain('@import')
    expect(clean).not.toContain('evil.example')
    expect(clean).toContain('stroke: #111')
    expect(clean).toContain('url(#myGrad)')
  })

  it('distinguishes opaque black/yellow rgb() from zero-alpha colors', () => {
    expect(isZeroAlphaColor('rgb(0, 0, 0)')).toBe(false)
    expect(isZeroAlphaColor('rgb(255, 255, 0)')).toBe(false)
    expect(isZeroAlphaColor('rgba(0, 0, 0, 1)')).toBe(false)
    expect(isZeroAlphaColor('rgb(0 0 0 / 0.5)')).toBe(false)
    expect(isZeroAlphaColor('none')).toBe(true)
    expect(isZeroAlphaColor('transparent')).toBe(true)
    expect(isZeroAlphaColor('rgba(0, 0, 0, 0)')).toBe(true)
    expect(isZeroAlphaColor('rgba(0, 0, 0, 0%)')).toBe(true)
    expect(isZeroAlphaColor('rgb(0 0 0 / 0)')).toBe(true)
    expect(isZeroAlphaColor('rgb(0 0 0 / 0%)')).toBe(true)
  })
})

describe('SVG unit conversion and viewport resolution', () => {
  it('converts CSS/SVG length units to px at 96 DPI', () => {
    expect(parseSvgLength('512')).toBe(512)
    expect(parseSvgLength('256px')).toBe(256)
    expect(parseSvgLength('1in')).toBe(96)
    expect(parseSvgLength('72pt')).toBeCloseTo(96, 6)
    expect(parseSvgLength('6pc')).toBe(96)
    expect(parseSvgLength('2.54cm')).toBeCloseTo(96, 6)
    expect(parseSvgLength('25.4mm')).toBeCloseTo(96, 6)
    expect(parseSvgLength('2em')).toBe(32)
    expect(parseSvgLength('100%')).toBeNull()
    expect(parseSvgLength('0')).toBeNull()
    expect(parseSvgLength('-10px')).toBeNull()
    expect(parseSvgLength('auto')).toBeNull()
    expect(parseSvgLength(null)).toBeNull()
  })

  it('parses viewBox strings with whitespace or commas', () => {
    expect(parseViewBox('0 0 512 512')).toEqual({ x: 0, y: 0, width: 512, height: 512 })
    expect(parseViewBox('-10,-20, 400, 200')).toEqual({ x: -10, y: -20, width: 400, height: 200 })
    expect(parseViewBox('0 0 0 100')).toBeNull()
    expect(parseViewBox('invalid')).toBeNull()
  })

  it('resolves viewport scaled to 2048px longest side', () => {
    const sq = resolveSvgViewport({ viewBox: '0 0 512 512', width: '512', height: '512' })
    expect(sq).toEqual({
      width: 2048,
      height: 2048,
      sourceWidth: 512,
      sourceHeight: 512,
      viewBox: { x: 0, y: 0, width: 512, height: 512 },
    })

    const wide = resolveSvgViewport({ width: '200mm', height: '100mm' })
    expect(wide?.width).toBe(2048)
    expect(wide?.height).toBe(1024)
    expect(wide?.viewBox).toBeNull()

    const vbOnly = resolveSvgViewport({ viewBox: '0 0 300 600', width: '100%', height: '100%' })
    expect(vbOnly?.width).toBe(1024)
    expect(vbOnly?.height).toBe(2048)

    expect(resolveSvgViewport({})).toBeNull()
  })
})

describe('SVG path subpath splitting', () => {
  it('splits compound paths at absolute and relative M/m commands', () => {
    const d = 'M10 20 L30 20 L30 40 Z m50 10 l20 0 l0 20 z M 0 0 H 50 V 50'
    const subs = splitSvgPathData(d)
    expect(subs).toHaveLength(3)

    expect(subs[0].closed).toBe(true)
    expect(subs[0].d).toBe('M10 20 L30 20 L30 40 Z')

    // After Z, cursor reset to (10, 20), so m50 10 moves to (60, 30)
    expect(subs[1].closed).toBe(true)
    expect(subs[1].d).toBe('M60 30 L80 30 L80 50 Z')

    expect(subs[2].closed).toBe(false)
    expect(subs[2].d).toBe('M0 0 H50 V50')
  })

  it('handles initial relative m with implicit lineto pairs and compact arc flags', () => {
    const d = 'm10,10 20,0 0,20 a25,25 0 0150,0 m-10-10 l10.5.5'
    const subs = splitSvgPathData(d)
    expect(subs).toHaveLength(2)

    // Initial m10,10 -> M10 10, implicit l20,0 -> L30 10, l0,20 -> L30 30, a...0150,0 -> A25 25 0 0 1 80 30
    expect(subs[0].d).toBe('M10 10 L30 10 L30 30 A25 25 0 0 1 80 30')
    expect(subs[0].closed).toBe(false)

    // Relative m-10-10 from (80, 30) -> M70 20, l10.5 .5 -> L80.5 20.5
    expect(subs[1].d).toBe('M70 20 L80.5 20.5')
  })

  it('skips bare M commands with no drawing segments', () => {
    const subs = splitSvgPathData('M0 0 M10 10 L20 20 M30 30')
    expect(subs).toHaveLength(1)
    expect(subs[0].d).toBe('M10 10 L20 20')
  })
})

describe('Jump-based sample splitting', () => {
  it('splits sampled points when consecutive distance exceeds 4x step', () => {
    const pts = new Float32Array([
      0, 0,
      1, 0,
      2, 0,
      3, 0,
      // jump of 50px
      53, 0,
      54, 0,
      55, 0,
      56, 0,
    ])
    const polys = splitSamplesByJumps(pts, false, 4, 1)
    expect(polys).toHaveLength(2)
    expect(polys[0].n).toBe(4)
    expect(polys[0].length).toBeCloseTo(3, 4)
    expect(polys[1].n).toBe(4)
    expect(polys[1].length).toBeCloseTo(3, 4)
  })
})

describe('Contour-tree splicing and vector finalization', () => {
  it('closes lollipop paths without doubling the main loop', () => {
    // Tail from (0,0) to (20,0), then square loop of perimeter 400 returning to (20,0)
    const verts: number[] = []
    for (let x = 0; x <= 20; x += 2) verts.push(x, 0)
    for (let y = 2; y <= 100; y += 2) verts.push(20, y)
    for (let x = 22; x <= 120; x += 2) verts.push(x, 100)
    for (let y = 98; y >= 0; y -= 2) verts.push(120, y)
    for (let x = 118; x >= 20; x -= 2) verts.push(x, 0)

    const rawPts = new Float32Array(verts)
    const raw: Polyline = {
      points: rawPts,
      n: rawPts.length >> 1,
      closed: false,
      length: computePolylineLength(rawPts, false),
    }

    const closed = prepareClosedLoop(raw, 2)
    expect(closed.closed).toBe(true)
    // Length should be ~420 (original) + ~20 (tail backtrack) = ~440, NOT 840
    expect(closed.length).toBeGreaterThan(430)
    expect(closed.length).toBeLessThan(460)
  })

  it('splices intersecting circles with near-zero connector ratio', () => {
    const c1 = makeCirclePoly(500, 500, 300, 256)
    const c2 = makeCirclePoly(650, 500, 250, 256)
    const c3 = makeCirclePoly(500, 650, 250, 256)
    const tour = buildSplicedClosedTour([c1, c2, c3], 4)
    expect(tour.connectorLengthRatio).toBeLessThan(0.01)
    expect(tour.n).toBeGreaterThan(700)
  })

  it('honestly counts bridges between disconnected islands', () => {
    const c1 = makeCirclePoly(200, 500, 50, 64)
    const c2 = makeCirclePoly(400, 500, 50, 64)
    // Gap between circles is 100px -> out and back = ~200px
    const tour = buildSplicedClosedTour([c1, c2], 4)
    expect(tour.connectorLength).toBeGreaterThan(195)
    expect(tour.connectorLength).toBeLessThan(205)
    expect(tour.connectorLengthRatio).toBeGreaterThan(0.2)
  })

  it('produces valid normalized PointPath contract from finalizeVectorPolylines', () => {
    const polys = [
      makeCirclePoly(1024, 1024, 600, 256),
      makeLinePoly(424, 1024, 1624, 1024, 128),
    ]
    const res = finalizeVectorPolylines(polys, 2048, 2048, 4096)
    expect(res.path.n).toBe(4096)
    expect(res.path.xy.length).toBe(8192)
    expect(res.contourCount).toBe(2)
    expect(res.connectorLengthRatio).toBeLessThan(0.02)
    expect(res.aspect).toBeCloseTo(1, 2)

    let maxAbs = 0
    for (let i = 0; i < res.path.xy.length; i++) {
      const v = res.path.xy[i]
      expect(Number.isFinite(v)).toBe(true)
      const a = Math.abs(v)
      if (a > maxAbs) maxAbs = a
    }
    expect(maxAbs).toBeLessThanOrEqual(0.5 + 1e-6)
  })

  it('throws TraceError with empty warning when given zero polylines', () => {
    expect(() => finalizeVectorPolylines([], 2048, 2048, 1024)).toThrow(TraceError)
  })
})

const FIXTURE_SVGS: Record<string, string> = {
  astrolabe: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" fill="none">
    <rect width="512" height="512" fill="#ffffff" />
    <g stroke="#111111" stroke-width="7.5">
      <circle cx="256" cy="256" r="184" />
      <ellipse cx="256" cy="256" rx="184" ry="74" transform="rotate(-30 256 256)" />
      <polygon points="256,88 280,232 424,256 280,280 256,424 232,280 88,256 232,232" />
    </g>
  </svg>`,
  lotus: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" fill="none">
    <rect width="512" height="512" fill="#ffffff" />
    <g stroke="#111111" stroke-width="8">
      <path d="M256 76 C214 148 198 228 214 316 C228 352 242 372 256 382 C270 372 284 352 298 316 C314 228 298 148 256 76 Z" />
      <path d="M214 316 C166 254 142 184 152 126 C188 156 216 206 232 272" />
      <path d="M256 134 L256 348" />
    </g>
  </svg>`,
  swallow: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" fill="none">
    <rect width="512" height="512" fill="#ffffff" />
    <g stroke="#111111" stroke-width="8">
      <path d="M432 162 L396 172 C376 154 344 152 324 172 L272 222 C230 156 176 106 106 78 C134 148 164 202 208 248 L112 288 C142 304 176 306 212 294 L164 388 L228 332 L248 424 L276 322 C314 304 352 274 378 230 C392 206 398 188 396 172" />
      <path d="M148 122 C188 158 222 198 248 242" />
      <circle cx="362" cy="176" r="5" fill="#111111" />
    </g>
  </svg>`,
}

describe('Sample SVG fixture checks', () => {
  for (const [name, text] of Object.entries(FIXTURE_SVGS)) {
    it(`sanitizes and resolves viewport cleanly for ${name}`, () => {
      const clean = sanitizeSvgString(text)
      expect(clean).toContain('<svg')
      expect(clean.toLowerCase()).not.toContain('<script')

      const vbMatch = /viewBox="([^"]+)"/.exec(clean)
      const wMatch = /\bwidth="([^"]+)"/.exec(clean)
      const hMatch = /\bheight="([^"]+)"/.exec(clean)
      const vp = resolveSvgViewport({
        viewBox: vbMatch?.[1],
        width: wMatch?.[1],
        height: hMatch?.[1],
      })
      expect(vp?.width).toBe(2048)
      expect(vp?.height).toBe(2048)

      // Every <path d="..."> splits cleanly into >= 1 valid subpath
      const pathRe = /<path[^>]*\bd="([^"]+)"/g
      let m: RegExpExecArray | null
      while ((m = pathRe.exec(clean)) !== null) {
        const subs = splitSvgPathData(m[1])
        expect(subs.length).toBeGreaterThanOrEqual(1)
        for (const s of subs) {
          expect(s.d.startsWith('M')).toBe(true)
        }
      }
    })
  }
})

import type React from 'react'

// Solid badge pills: the badge's own colour as the fill, white text.
// Light fills (logo green, key green, light blue) are deepened, same hue,
// just far enough that white text reaches 4.5:1. Fills that already pass are
// left exactly as they are.
export const PILL_TEXT = '#ffffff'
const MIN_CONTRAST = 4.5

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (v: number): number => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

const whiteContrast = (rgb: [number, number, number]): number => 1.05 / (luminance(rgb) + 0.05)

const toHex = (rgb: number[]): string =>
  '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')

const cache = new Map<string, string>()

// The fill, darkened toward black in small steps until white text on it
// passes MIN_CONTRAST. Non-hex input is returned unchanged.
export function deepenForWhite(fill: string): string {
  const key = fill.toLowerCase()
  const hit = cache.get(key)
  if (hit) return hit
  const rgb = parseHex(fill)
  let out = fill
  if (rgb && whiteContrast(rgb) < MIN_CONTRAST) {
    let k = 1
    let next = rgb
    while (k > 0.2 && whiteContrast(next) < MIN_CONTRAST) {
      k -= 0.02
      next = rgb.map((v) => v * k) as [number, number, number]
    }
    out = toHex(next)
  }
  cache.set(key, out)
  return out
}

export function solidPill(fill: string): React.CSSProperties {
  const bg = deepenForWhite(fill)
  return { background: bg, color: PILL_TEXT, borderColor: bg }
}

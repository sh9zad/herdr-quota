// The arc gauges as SVG markup, for the surfaces that draw Svg (desktop, editor, mobile).
// Same geometry and palette as the Herdr mod: a 270° dial open at the bottom, filling
// clockwise, a white needle tip at the fill end, and a grey tick where an even burn sits now.
import type { Provider, Win } from '../types'

import { pace, remainOf, windowLabel } from './data'

export const C = {
  hull: '#0C1118',
  plate: '#101722',
  line: '#1B2533',
  lineHi: '#2A3850',
  dim: '#5B6C82',
  mid: '#8C9DB4',
  text: '#D6E2F0',
  white: '#F4F8FF',
  ok: '#4BE3A4',
  warn: '#FFB547',
  crit: '#FF5A5F',
}
export const ACCENT: Record<Provider, string> = { claude: '#FF9E6B', codex: '#6CD6FF' }

export const level = (remain: number, accent: string) =>
  remain <= 10 ? C.crit : remain <= 25 ? C.warn : accent

const START = 135
const SWEEP = 270
const rad = (d: number) => (d * Math.PI) / 180
const f1 = (n: number) => n.toFixed(1)
const pt = (c: number, r: number, deg: number): [number, number] => [c + r * Math.cos(rad(deg)), c + r * Math.sin(rad(deg))]

function arc(c: number, r: number, from: number, to: number) {
  const [sx, sy] = pt(c, r, from)
  const [ex, ey] = pt(c, r, to)
  return `M${f1(sx)} ${f1(sy)} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${f1(ex)} ${f1(ey)}`
}
function radial(c: number, r1: number, r2: number, deg: number) {
  const [sx, sy] = pt(c, r1, deg)
  const [ex, ey] = pt(c, r2, deg)
  return `M${f1(sx)} ${f1(sy)} L${f1(ex)} ${f1(ey)}`
}

// One dial, as a <g> placed at (x, y), `size` square.
function dial(w: Win, accent: string, x: number, y: number, size: number, now: number) {
  const c = size / 2
  const r = c - 14
  const remain = remainOf(w)
  const col = level(remain, accent)
  const end = START + (SWEEP * remain) / 100
  const p = pace(w, now)
  let ticks = ''
  for (let q = 0; q <= 100; q += 2) {
    const deg = START + (SWEEP * q) / 100
    ticks += radial(c, q % 10 === 0 ? r + 3 : r + 6, r + 9, deg) + ' '
  }
  const parts = [
    `<path d="${ticks}" stroke="${C.lineHi}" stroke-width="1" fill="none"/>`,
    `<path d="${arc(c, r, START, START + SWEEP)}" stroke="${C.line}" stroke-width="3" fill="none"/>`,
    `<path d="${arc(c, r - 13, START, START + SWEEP)}" stroke="${C.line}" stroke-width="1" fill="none"/>`,
  ]
  if (remain > 0.4) {
    const a = arc(c, r, START, end)
    parts.push(
      `<path d="${a}" stroke="${col}" stroke-opacity="0.10" stroke-width="11" fill="none"/>`,
      `<path d="${a}" stroke="${col}" stroke-opacity="0.22" stroke-width="6" fill="none"/>`,
      `<path d="${a}" stroke="${col}" stroke-width="2.5" fill="none" stroke-linecap="round"/>`,
      `<path d="${radial(c, r - 6, r + 9, end)}" stroke="${C.white}" stroke-width="2"/>`,
    )
  }
  if (p.expected != null) {
    const deg = START + (SWEEP * (100 - p.expected)) / 100
    parts.push(`<path d="${radial(c, r - 5, r + 5, deg)}" stroke="${C.mid}" stroke-width="1.5"/>`)
  }
  const big = Math.round(size * 0.24)
  parts.push(
    `<text x="${c}" y="${c + big * 0.25}" text-anchor="middle" font-size="${big}" font-weight="300" fill="${C.white}">${Math.round(remain)}<tspan font-size="12" fill="${C.mid}">%</tspan></text>`,
    `<text x="${c}" y="${c + big * 0.25 + 16}" text-anchor="middle" font-size="10" fill="${C.dim}" letter-spacing="1">LEFT</text>`,
    `<text x="${c}" y="${size - 6}" text-anchor="middle" font-size="12" fill="${col}">${windowLabel(w.minutes)}</text>`,
  )
  return `<g transform="translate(${x} ${y})">${parts.join('')}</g>`
}

// One account card: its dials in a row on a dark plate with HUD corner brackets.
export function cardSvg(windows: Win[], provider: Provider, now: number) {
  const size = 150
  const gap = 12
  const pad = 10
  const n = Math.max(1, windows.length)
  const W = pad * 2 + n * size + (n - 1) * gap
  const H = pad * 2 + size
  const accent = ACCENT[provider]
  const b = 10
  const bracket = (x: number, y: number, dx: number, dy: number) =>
    `<path d="M${x} ${y + dy * b} L${x} ${y} L${x + dx * b} ${y}" stroke="${accent}" stroke-opacity="0.7" stroke-width="1.2" fill="none"/>`
  const dials = windows.map((w, i) => dial(w, accent, pad + i * (size + gap), pad, size, now)).join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="ui-monospace, Menlo, monospace">` +
    `<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="3" fill="${C.hull}" stroke="${C.line}"/>` +
    bracket(1, 1, 1, 1) + bracket(W - 1, 1, -1, 1) + bracket(1, H - 1, 1, -1) + bracket(W - 1, H - 1, -1, -1) +
    dials +
    `</svg>`
  )
}

/**
 * AnfoGame 品牌 mark 生成器（SSOT = 本脚本中的几何定义）。
 *
 * 产出（均从同一份几何派生，避免多份事实漂移）：
 *   - apps/shell/src/renderer/src/assets/logo.svg        页面页脚 mark（<img> 直接引用）
 *   - apps/shell/resources/logo-16.png                   托盘 100% DPI
 *   - apps/shell/resources/logo-32.png                   托盘 HiDPI / 任务栏
 *   - apps/shell/resources/logo-64.png
 *   - apps/shell/resources/logo-256.png                  任务栏窗口图标
 *
 * 造型 = 「手柄 + 火花」（单色，品牌靛蓝）。零依赖：手写 PNG 编码（node:zlib + 自算 CRC32）。
 * 重跑：node scripts/gen-icon.mjs
 */
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const shellRoot = resolve(__dirname, '..', 'apps', 'shell')

/** 品牌色 = 主题 --sidebar-primary 靛蓝系（oklch(0.488 0.243 264)）的 sRGB 近似。 */
const BRAND = { r: 17, g: 72, b: 230 }
const BRAND_HEX = '#1148e6'

/* ------------------------------ 几何（24×24 画布） ------------------------------ */

// 手柄本体 = 一根圆角横条 + 左右两个圆形握把（并集）
const BODY_RECT = { x: 3, y: 8, w: 18, h: 7, r: 3.5 }
const GRIP_LEFT = { cx: 6.5, cy: 14.5, r: 4.2 }
const GRIP_RIGHT = { cx: 17.5, cy: 14.5, r: 4.2 }

// 内部细节 = 负空间挖空（D-pad 十字 + 两枚按键）
const DPAD_H = { x: 5.9, y: 11.85, w: 2.8, h: 0.9, r: 0.42 }
const DPAD_V = { x: 6.85, y: 10.9, w: 0.9, h: 2.8, r: 0.42 }
const BTN_A = { cx: 16.8, cy: 11.7, r: 0.62 }
const BTN_B = { cx: 18.35, cy: 13.15, r: 0.62 }

// 火花 = 四角星（上/右/下/左尖，中间凹）
const SPARK = star({ cx: 19.4, cy: 5.4, ro: 2.95, ri: 1.12, n: 4, startDeg: -90 })

function roundedRectContains(px, py, { x, y, w, h, r }) {
  const rx = Math.min(r, w / 2, h / 2)
  const cx = Math.min(Math.max(px, x + rx), x + w - rx)
  const cy = Math.min(Math.max(py, y + rx), y + h - rx)
  const dx = px - cx
  const dy = py - cy
  return dx * dx + dy * dy <= rx * rx
}
function circleContains(px, py, { cx, cy, r }) {
  const dx = px - cx
  const dy = py - cy
  return dx * dx + dy * dy <= r * r
}
function polygonContains(px, py, pts) {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x
    const yi = pts[i].y
    const xj = pts[j].x
    const yj = pts[j].y
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
    if (intersect) inside = !inside
  }
  return inside
}
function star({ cx, cy, ro, ri, n, startDeg }) {
  const pts = []
  for (let i = 0; i < n * 2; i++) {
    const ang = ((startDeg + (i * 180) / n) * Math.PI) / 180
    const r = i % 2 === 0 ? ro : ri
    pts.push({ x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) })
  }
  return pts
}

const inGamepad = (px, py) =>
  roundedRectContains(px, py, BODY_RECT) || circleContains(px, py, GRIP_LEFT) || circleContains(px, py, GRIP_RIGHT)
const inDetail = (px, py) =>
  roundedRectContains(px, py, DPAD_H) ||
  roundedRectContains(px, py, DPAD_V) ||
  circleContains(px, py, BTN_A) ||
  circleContains(px, py, BTN_B)
const inSpark = (px, py) => polygonContains(px, py, SPARK)

/** 采样一个点是否落在 mark 内（details=false 时忽略内部挖空——16px 保形）。 */
function sample(px, py, details) {
  const pad = inGamepad(px, py) && !(details && inDetail(px, py))
  return pad || inSpark(px, py)
}

/* ------------------------------ PNG 编码 ------------------------------ */

const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const body = Buffer.concat([typeBuf, data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}
function encodePng(size, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  // 每行前加 filter 字节 0
  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const idat = deflateSync(raw, { level: 9 })
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))])
}

/** 栅格化：N×N 超采样求覆盖率 → alpha；颜色恒品牌色。 */
function render(size, { details }) {
  const SS = 4 // 4×4 supersample
  const pxPerUnit = size / 24
  const rgba = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let hits = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ux = (x + (sx + 0.5) / SS) / pxPerUnit
          const uy = (y + (sy + 0.5) / SS) / pxPerUnit
          if (sample(ux, uy, details)) hits++
        }
      }
      const a = Math.round((hits / (SS * SS)) * 255)
      const o = (y * size + x) * 4
      rgba[o] = BRAND.r
      rgba[o + 1] = BRAND.g
      rgba[o + 2] = BRAND.b
      rgba[o + 3] = a
    }
  }
  return encodePng(size, rgba)
}

/* ------------------------------ SVG（页脚 mark） ------------------------------ */

function svg() {
  const rr = (o, fill) =>
    `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="${o.r}" fill="${fill}"/>`
  const circ = (o, fill) => `<circle cx="${o.cx}" cy="${o.cy}" r="${o.r}" fill="${fill}"/>`
  const sparkPath = `M ${SPARK.map((p) => `${p.x.toFixed(3)} ${p.y.toFixed(3)}`).join(' L ')} Z`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none">
  <mask id="anfogame-mark">
    <rect width="24" height="24" fill="#000"/>
    <g fill="#fff">
      ${rr(BODY_RECT, '#fff')}
      ${circ(GRIP_LEFT, '#fff')}
      ${circ(GRIP_RIGHT, '#fff')}
    </g>
    <g fill="#000">
      ${rr(DPAD_H, '#000')}
      ${rr(DPAD_V, '#000')}
      ${circ(BTN_A, '#000')}
      ${circ(BTN_B, '#000')}
    </g>
  </mask>
  <rect width="24" height="24" mask="url(#anfogame-mark)" fill="${BRAND_HEX}"/>
  <path d="${sparkPath}" fill="${BRAND_HEX}"/>
</svg>
`
}

/* ------------------------------ 产出 ------------------------------ */

mkdirSync(resolve(shellRoot, 'resources'), { recursive: true })
mkdirSync(resolve(shellRoot, 'src', 'renderer', 'src', 'assets'), { recursive: true })

writeFileSync(resolve(shellRoot, 'src', 'renderer', 'src', 'assets', 'logo.svg'), svg(), 'utf8')

const outputs = [
  { size: 16, details: false, name: 'logo-16.png' },
  { size: 32, details: true, name: 'logo-32.png' },
  { size: 64, details: true, name: 'logo-64.png' },
  { size: 256, details: true, name: 'logo-256.png' }
]
for (const { size, details, name } of outputs) {
  writeFileSync(resolve(shellRoot, 'resources', name), render(size, { details }))
  console.log('wrote', name)
}
console.log('wrote src/renderer/src/assets/logo.svg')

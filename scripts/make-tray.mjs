// Draws the tray icons (a screen with the notch open) without any image library: node scripts/make-tray.mjs
import { writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}
const box = (x, y, x0, y0, x1, y1, r) => {
  const dx = Math.max(x0 + r - x, 0, x - x1 + r), dy = Math.max(y0 + r - y, 0, y - y1 + r)
  return x >= x0 && x <= x1 && y >= y0 && y <= y1 && Math.hypot(dx, dy) <= r
}
const inside = (x, y) => (box(x, y, 1, 2.5, 17, 15.5, 3) && !box(x, y, 2.5, 4, 15.5, 14, 1.6)) || box(x, y, 5.5, 1.5, 12.5, 8.5, 2)
function png(size, [r, g, b]) {
  const rows = [], k = 18 / size
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4)
    for (let x = 0; x < size; x++) {
      let hits = 0
      for (let i = 0; i < 16; i++) if (inside((x + (i % 4) / 4 + 0.125) * k, (y + Math.floor(i / 4) / 4 + 0.125) * k)) hits++
      row.set([r, g, b, Math.round((hits / 16) * 255)], 1 + x * 4)
    }
    rows.push(row)
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(size); head.writeUInt32BE(size, 4); head.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}
const save = (name, size, color) => writeFileSync(new URL(`../resources/${name}`, import.meta.url), png(size, color))
save('trayTemplate.png', 18, [0, 0, 0]); save('trayTemplate@2x.png', 36, [0, 0, 0])
save('tray.png', 32, [124, 156, 255])

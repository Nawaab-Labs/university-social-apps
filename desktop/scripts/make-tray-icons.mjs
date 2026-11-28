// Draws the tray icons (a ring with a dot) as PNGs, with no dependencies.
// Run: node scripts/make-tray-icons.mjs   (output goes to resources/)
import { writeFileSync } from 'node:fs'
import { deflateSync, crc32 } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'resources')

function png(size, rgb) {
  const samples = 4
  const raw = Buffer.alloc(size * (size * 4 + 1))
  const c = size / 2
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x++) {
      let hit = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const d = Math.hypot(x + (sx + 0.5) / samples - c, y + (sy + 0.5) / samples - c) / size
          if ((d <= 0.44 && d >= 0.3) || d <= 0.14) hit++
        }
      }
      const o = y * (size * 4 + 1) + 1 + x * 4
      raw[o] = rgb[0]
      raw[o + 1] = rgb[1]
      raw[o + 2] = rgb[2]
      raw[o + 3] = Math.round((255 * hit) / (samples * samples))
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// macOS template images are black with alpha; the system tints them.
for (const [name, rgb] of [['trayTemplate', [0, 0, 0]], ['tray', [47, 111, 237]]]) {
  writeFileSync(join(outDir, `${name}.png`), png(18, rgb))
  writeFileSync(join(outDir, `${name}@2x.png`), png(36, rgb))
}

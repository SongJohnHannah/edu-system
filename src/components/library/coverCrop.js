function rectangle(left = 0, top = 0, right = 1, bottom = 1) {
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
}

export function validCoverCorners(points) {
  return points.every((point, index) => {
    const next = points[(index + 1) % 4]
    const after = points[(index + 2) % 4]
    return (next.x - point.x) * (after.y - next.y) - (next.y - point.y) * (after.x - next.x) > 0.012
  })
}

// Look for four long, consistent edges around the center. If the background and
// cover are too similar, leave the captured area available for manual adjustment.
export function suggestCoverCorners(image) {
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 320 / Math.max(image.naturalWidth, image.naturalHeight))
  const w = canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  const h = canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  if (Math.min(w, h) < 40) return rectangle()
  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, 0, 0, w, h)
  const { data } = ctx.getImageData(0, 0, w, h)
  const gray = new Uint8Array(w * h)
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4
    gray[i] = (data[p] + 2 * data[p + 1] + data[p + 2]) / 4
  }

  function edge(vertical, start, end) {
    const length = vertical ? w : h
    const span = vertical ? h : w
    const first = Math.floor(span * 0.19)
    const last = Math.ceil(span * 0.81)
    const offset = vertical ? 2 : 2 * w
    let bestScore = (last - first) * 0.46
    let best = null
    for (let p = Math.max(2, Math.round(start * length)); p < Math.min(length - 2, Math.round(end * length)); p++) {
      let light = 0
      let dark = 0
      for (let cross = first; cross < last; cross++) {
        const index = vertical ? cross * w + p : p * w + cross
        const difference = gray[index + offset] - gray[index - offset]
        if (difference >= 25) light++
        else if (difference <= -25) dark++
      }
      const score = Math.max(light, dark)
      if (score > bestScore) {
        bestScore = score
        best = p / length
      }
    }
    return best
  }

  const left = edge(true, 0.025, 0.34)
  const right = edge(true, 0.66, 0.975)
  const top = edge(false, 0.025, 0.33)
  const bottom = edge(false, 0.67, 0.975)
  if ([left, top, right, bottom].some(value => value === null)) return rectangle()
  const ratio = (right - left) * w / ((bottom - top) * h)
  return ratio >= 0.48 && ratio <= 1.35 && (right - left) * (bottom - top) >= 0.26
    ? rectangle(left, top, right, bottom) : rectangle()
}

export function cropCover(image, points) {
  const w = image.naturalWidth
  const h = image.naturalHeight
  const [a, b, c, d] = points.map(point => ({ x: point.x * w, y: point.y * h }))
  const distance = (p, q) => Math.hypot(q.x - p.x, q.y - p.y)
  const width = (distance(a, b) + distance(d, c)) / 2
  const height = (distance(a, d) + distance(b, c)) / 2
  const shrink = Math.min(1, 1440 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * shrink))
  canvas.height = Math.max(1, Math.round(height * shrink))
  const context = canvas.getContext('2d')
  if (a.x === d.x && b.x === c.x && a.y === b.y && d.y === c.y) {
    context.drawImage(image, a.x, a.y, width, height, 0, 0, canvas.width, canvas.height)
    return canvas
  }

  // Project a rectangle onto the four chosen corners to correct a tilted cover.
  const dx1 = b.x - c.x, dx2 = d.x - c.x, dx3 = a.x - b.x + c.x - d.x
  const dy1 = b.y - c.y, dy2 = d.y - c.y, dy3 = a.y - b.y + c.y - d.y
  const det = dx1 * dy2 - dx2 * dy1
  const g = (dx3 * dy2 - dx2 * dy3) / det
  const k = (dx1 * dy3 - dx3 * dy1) / det
  const ax = b.x - a.x + g * b.x, bx = d.x - a.x + k * d.x
  const ay = b.y - a.y + g * b.y, by = d.y - a.y + k * d.y
  const source = document.createElement('canvas')
  source.width = w
  source.height = h
  const sourceContext = source.getContext('2d')
  sourceContext.drawImage(image, 0, 0)
  const original = new Uint32Array(sourceContext.getImageData(0, 0, w, h).data.buffer)
  const result = context.createImageData(canvas.width, canvas.height)
  const output = new Uint32Array(result.data.buffer)
  for (let y = 0; y < canvas.height; y++) {
    const v = (y + 0.5) / canvas.height
    for (let x = 0; x < canvas.width; x++) {
      const u = (x + 0.5) / canvas.width
      const z = g * u + k * v + 1
      const sx = Math.max(0, Math.min(w - 1, Math.floor((ax * u + bx * v + a.x) / z)))
      const sy = Math.max(0, Math.min(h - 1, Math.floor((ay * u + by * v + a.y) / z)))
      output[y * canvas.width + x] = original[sy * w + sx]
    }
  }
  context.putImageData(result, 0, 0)
  return canvas
}

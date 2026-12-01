const jpegPrefix = 'data:image/jpeg;base64,'
export const savedCoverLimit = 58_000

function fitsJpegBounds(data, maxSide) {
  const frameMarkers = [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]
  for (let offset = 2; offset + 4 <= data.length;) {
    if (data[offset++] !== 0xff) return false
    while (data[offset] === 0xff) offset++
    const marker = data[offset++]
    if (marker === 0xda || offset + 2 > data.length) return false
    const size = data.readUInt16BE(offset)
    if (size < 2 || offset + size > data.length) return false
    if (frameMarkers.includes(marker)) {
      if (size < 8) return false
      const height = data.readUInt16BE(offset + 3)
      const width = data.readUInt16BE(offset + 5)
      return width > 0 && height > 0 && width <= maxSide && height <= maxSide
    }
    offset += size
  }
  return false
}

export function decodeCover(value, limit = savedCoverLimit, maxSide = 480) {
  if (typeof value !== 'string' || value.length > limit || !value.startsWith(jpegPrefix)) return null
  const encoded = value.slice(jpegPrefix.length)
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null
  const data = Buffer.from(encoded, 'base64')
  if (data.length < 6 || data[0] !== 255 || data[1] !== 216 || data[2] !== 255 || data.at(-2) !== 255 || data.at(-1) !== 217) return null
  return fitsJpegBounds(data, maxSide) ? data : null
}

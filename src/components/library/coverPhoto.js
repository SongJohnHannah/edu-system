export function readPhoto(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function jpeg(image, longSide, limit) {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  for (let edge = longSide; edge >= 160; edge = Math.floor(edge * 0.75)) {
    const scale = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight))
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    context.fillStyle = 'white'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const data = canvas.toDataURL('image/jpeg', 0.84)
    if (data.length <= limit) return data
  }
  throw new Error('无法压缩封面照片')
}

export async function prepareCoverPhoto(file) {
  try {
    const image = new Image()
    image.src = await readPhoto(file)
    await image.decode()
    return { cover: jpeg(image, 480, 58_000), ocr: jpeg(image, 1440, 1_600_000) }
  } catch { throw new Error('无法读取封面照片，请拍照或选择 JPG、PNG 图片') }
}

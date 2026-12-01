import { cropCover } from './coverCrop.js'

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
  const width = image.naturalWidth || image.width
  const height = image.naturalHeight || image.height
  for (let edge = longSide; edge >= 160; edge = Math.floor(edge * 0.75)) {
    const scale = Math.min(1, edge / Math.max(width, height))
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    context.fillStyle = 'white'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const data = canvas.toDataURL('image/jpeg', 0.84)
    if (data.length <= limit) return data
  }
  throw new Error('无法压缩封面照片')
}

export async function loadCoverPhoto(file) {
  try {
    const image = new Image()
    image.src = await readPhoto(file)
    await image.decode()
    if (Math.max(image.naturalWidth, image.naturalHeight) > 1600) {
      image.src = jpeg(image, 1600, 900_000)
      await image.decode()
    }
    return image
  } catch { throw new Error('无法读取封面照片，请拍照或选择 JPG、PNG 图片') }
}
export function prepareCoverPhoto(image, points) {
  const cropped = cropCover(image, points)
  return { cover: jpeg(cropped, 480, 58_000), ocr: jpeg(cropped, 1440, 640_000) }
}

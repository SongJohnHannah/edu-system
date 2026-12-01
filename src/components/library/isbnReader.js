export async function createIsbnReader() {
  const { BarcodeFormat, BinaryBitmap, BrowserMultiFormatReader, DecodeHintType, HybridBinarizer, NotFoundException, RGBLuminanceSource } = await import('@zxing/library')
  const hints = new Map([[DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13]], [DecodeHintType.TRY_HARDER, true]])
  const reader = new BrowserMultiFormatReader(hints)

  return {
    async fromImage(url) {
      try { return (await reader.decodeFromImageUrl(url)).getText() }
      finally { reader.reset() }
    },
    fromFrame(context) {
      const { width, height } = context.canvas
      const { data } = context.getImageData(0, 0, width, height)
      const pixels = new Int32Array(data.buffer, data.byteOffset, width * height)
      const luminance = new RGBLuminanceSource(pixels, width, height)
      try { return reader.decodeBitmap(new BinaryBitmap(new HybridBinarizer(luminance))).getText() }
      catch (err) {
        if (err instanceof NotFoundException) return null
        throw err
      }
    }
  }
}

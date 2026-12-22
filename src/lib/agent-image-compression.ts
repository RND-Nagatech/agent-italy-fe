const MAX_PIXELS = 32_000_000
const MAX_EDGE = 16_384
const QUALITY = [0.96, 0.92, 0.88]

// Read dimensions before decoding to bound raster allocation. Never flatten animation.
async function imageDimensions(file: File) {
  const bytes = new Uint8Array(await file.slice(0, 1024 * 1024).arrayBuffer())
  const view = new DataView(bytes.buffer)
  const text = (at: number, length: number) => String.fromCharCode(...bytes.slice(at, at + length))
  if (bytes[0] === 137 && text(1, 3) === 'PNG' && bytes.length >= 24) {
    let offset = 8
    while (offset + 8 <= bytes.length) {
      const size = view.getUint32(offset), kind = text(offset + 4, 4)
      if (kind === 'acTL') throw new Error('PNG animasi tidak dikompres otomatis agar semua frame tetap utuh.')
      if (kind === 'IDAT') return { width: view.getUint32(16), height: view.getUint32(20) }
      offset += size + 12
    }
  } else if (bytes[0] === 255 && bytes[1] === 216) {
    let offset = 2
    while (offset + 9 <= bytes.length) {
      if (bytes[offset++] !== 255) break
      while (bytes[offset] === 255) offset++
      const marker = bytes[offset++]
      if (marker === 217 || marker === 218) break
      if (marker === 1 || marker >= 208 && marker <= 215) continue
      const size = view.getUint16(offset)
      if (size < 2) break
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) return { height: view.getUint16(offset + 3), width: view.getUint16(offset + 5) }
      offset += size
    }
  } else if (text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP' && bytes.length >= 30) {
    const chunk = text(12, 4)
    if (chunk === 'VP8X') {
      if (bytes[20] & 2) throw new Error('WebP animasi tidak dikompres otomatis agar semua frame tetap utuh.')
      return { width: 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16), height: 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16) }
    }
    if (chunk === 'VP8 ') return { width: view.getUint16(26, true) & 16383, height: view.getUint16(28, true) & 16383 }
    if (chunk === 'VP8L') return { width: 1 + bytes[21] + ((bytes[22] & 63) << 8), height: 1 + (bytes[22] >> 6) + (bytes[23] << 2) + ((bytes[24] & 15) << 10) }
  }
  throw new Error('Kompresi otomatis mendukung JPG, PNG, dan WebP statis. Kurangi pilihan atau gunakan gambar statis yang lebih kecil.')
}

export async function compressAgentImage(file: File, targetBytes: number): Promise<File> {
  const dimensions = await imageDimensions(file)
  if (!dimensions.width || !dimensions.height || dimensions.width * dimensions.height > MAX_PIXELS || Math.max(dimensions.width, dimensions.height) > MAX_EDGE) throw new Error('Dimensi gambar terlalu besar untuk kompresi otomatis. Gunakan gambar maksimal 32 megapiksel.')
  let image: ImageBitmap | HTMLImageElement
  let localUrl: string | undefined
  if (typeof createImageBitmap === 'function') image = await createImageBitmap(file)
  else {
    localUrl = URL.createObjectURL(file)
    image = new Image()
    try { image.src = localUrl; await image.decode() } catch (error) { URL.revokeObjectURL(localUrl); throw error }
  }
  const width = image.width, height = image.height
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : document.createElement('canvas')
  try {
    for (const scale of [1, 0.9, 0.8, 0.7]) {
      if (scale < 1 && Math.min(width, height) * scale < Math.min(1200, width, height)) break
      canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale)
      const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null
      if (!context) throw new Error('Browser belum dapat menyiapkan kompresi gambar.')
      context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      for (const quality of QUALITY) {
        const blob = 'convertToBlob' in canvas ? await canvas.convertToBlob({ type: 'image/jpeg', quality }) : await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('Gambar belum dapat dikompres.')), 'image/jpeg', quality))
        if (blob.type !== 'image/jpeg') throw new Error('Browser belum mendukung format kompresi gambar yang diperlukan.')
        if (blob.size > 0 && blob.size <= targetBytes && blob.size < file.size) {
          const filename = `${file.name.replace(/\.[^.]+$/, '')}-terkompres.jpg`
          const result = new File([blob], filename, { type: blob.type, lastModified: file.lastModified })
          if (file.webkitRelativePath) Object.defineProperty(result, 'webkitRelativePath', { value: file.webkitRelativePath.replace(/[^/]+$/, filename) })
          return result
        }
      }
    }
    throw new Error('Batas ukuran belum tercapai pada kualitas kompresi yang dipertahankan. Kurangi jumlah file agar angka pada tabel tetap jelas.')
  } finally {
    if ('close' in image) image.close()
    canvas.width = 1; canvas.height = 1
    if (localUrl) URL.revokeObjectURL(localUrl)
  }
}

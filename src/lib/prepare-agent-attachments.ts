import { agentAttachmentMime, planAgentAttachments, type AgentAttachmentLimits, type AgentAttachmentSource } from './agent-attachment-files.ts'
import { compressAgentImage } from './agent-image-compression.ts'

type Pending = { mime: string; size: number }
type Compressor = (file: File, targetBytes: number) => Promise<File>

function imageCompressor() {
  let worker: Worker | undefined
  const compress: Compressor = async (file, targetBytes) => {
    // One worker and one raster at a time; encoding does not block chat rendering.
    if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function') {
      worker ??= new Worker(new URL('./agent-image-compression.worker.ts', import.meta.url), { type: 'module' })
      return new Promise<File>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Kompresi terlalu lama. Kurangi ukuran atau jumlah gambar.')), 60_000)
        worker!.onmessage = event => { clearTimeout(timeout); event.data.error ? reject(new Error(event.data.error)) : resolve(event.data.file) }
        worker!.onerror = () => { clearTimeout(timeout); reject(new Error('Kompresi gambar belum berhasil. Coba gunakan browser terbaru.')) }
        worker!.postMessage({ file, targetBytes })
      })
    }
    return compressAgentImage(file, targetBytes)
  }
  return { compress, dispose: () => worker?.terminate() }
}

export async function prepareAgentAttachments(input: readonly File[], source: AgentAttachmentSource, pending: readonly Pending[], limits: AgentAttachmentLimits,
  progress: (message: string) => void = () => {}, suppliedCompressor?: Compressor) {
  const initial = planAgentAttachments(input, source, pending, limits, true)
  if (initial.error) throw new Error(initial.error)
  const strict = planAgentAttachments(initial.files, source, pending, limits)
  if (!strict.error) return { ...strict, originalBytes: strict.files.reduce((sum, file) => sum + file.size, 0), compressedCount: 0 }
  const engine = suppliedCompressor ? { compress: suppliedCompressor, dispose() {} } : imageCompressor()
  try {
    const originalBytes = initial.files.reduce((sum, file) => sum + file.size, 0)
    const pendingBytes = pending.reduce((sum, file) => sum + file.size, 0)
    const maxTotal = Math.min(limits.maxTotalBytes ?? 10 * 1024 * 1024, 10 * 1024 * 1024)
    const compressible = initial.files.filter(file => ['image/jpeg', 'image/png', 'image/webp'].includes(agentAttachmentMime(file)!))
    const fixedBytes = initial.files.filter(file => !compressible.includes(file)).reduce((sum, file) => sum + file.size, 0)
    let budget = Math.floor((maxTotal - pendingBytes - fixedBytes) * 0.95)
    let remainingOriginal = compressible.reduce((sum, file) => sum + file.size, 0)
    if (budget <= 0 || !compressible.length) throw new Error('PDF, GIF, atau lampiran yang sudah diunggah memenuhi batas total 10 MB. Kurangi pilihan atau perkecil file tersebut terlebih dahulu.')
    const prepared: File[] = []
    let compressedCount = 0
    for (const file of initial.files) {
      if (!compressible.includes(file)) { prepared.push(file); continue }
      const target = Math.min(limits.maxImageBytes, Math.floor(budget * file.size / remainingOriginal))
      progress(`Menyiapkan ${prepared.length + 1} dari ${initial.files.length} file: ${file.name}`)
      let next = file
      if (file.size > target) {
        try { next = await engine.compress(file, target) }
        catch (error) { throw new Error(`${file.name}: ${error instanceof Error ? error.message : 'Kompresi belum berhasil.'} Tidak ada file baru yang diunggah.`) }
        if (!next.size || next.size > target) throw new Error(`${file.name}: hasil kompresi belum memenuhi batas. Kurangi jumlah file.`)
        // Relative paths are not preserved by the worker structured-clone algorithm.
        if (file.webkitRelativePath && !next.webkitRelativePath) Object.defineProperty(next, 'webkitRelativePath', { value: file.webkitRelativePath.replace(/[^/]+$/, next.name) })
        compressedCount++
      }
      prepared.push(next); budget -= next.size; remainingOriginal -= file.size
    }
    const result = planAgentAttachments(prepared, source, pending, limits)
    if (result.error) throw new Error(result.error)
    return { ...result, originalBytes, compressedCount }
  } finally { engine.dispose() }
}

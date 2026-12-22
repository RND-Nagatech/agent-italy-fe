export const AGENT_ATTACHMENT_ACCEPT = '.pdf,.jpg,.jpeg,.png,.gif,.webp,application/pdf,image/jpeg,image/png,image/gif,image/webp'
export type AgentAttachmentSource = 'files' | 'folder'
type PendingFile = { mime: string; size: number }
export const AGENT_ATTACHMENT_MAX_FILES = 100
export const AGENT_ATTACHMENT_MAX_TOTAL_BYTES = 10 * 1024 * 1024
export type AgentAttachmentLimits = { maxFiles: number; maxFileBytes: number; maxImageBytes: number; maxTotalBytes?: number }

const mimeByExtension: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
}
export function agentAttachmentMime(file: Pick<File, 'name'>): string | null {
  const extension = file.name.split('.').at(-1)?.toLowerCase() ?? ''
  return Object.hasOwn(mimeByExtension, extension) ? mimeByExtension[extension] : null
}

export function inspectAgentAttachments(input: readonly File[], source: AgentAttachmentSource) {
  const skipped: string[] = []
  const files = input.filter(file => {
    if (source === 'folder' && (file.webkitRelativePath || file.name).split(/[\\/]/).some(part => part.startsWith('.') || part === '__MACOSX')) return false
    if (agentAttachmentMime(file)) return true
    skipped.push(file.webkitRelativePath || file.name)
    return false
  })
  const roots = [...new Set(input.map(file => file.webkitRelativePath?.split('/')[0]).filter(Boolean))]
  const folderName = source === 'folder' ? roots.length === 1 ? roots[0]! : 'pilihan' : null
  if (source === 'folder') files.sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, 'id', { numeric: true }))
  return { files, skipped, folderName }
}

/** Validate the whole selection before uploading any part of a folder. */
export function planAgentAttachments(input: readonly File[], source: AgentAttachmentSource, pending: readonly PendingFile[], limits: AgentAttachmentLimits, beforeCompression = false) {
  const { files, skipped, folderName } = inspectAgentAttachments(input, source)
  const fail = (error: string) => ({ files: [] as File[], skipped, folderName, error })
  if (source === 'files' && skipped.length) return fail('Format didukung: PDF, JPG, PNG, GIF, dan WebP.')
  if (!files.length) return fail(source === 'folder' ? 'Folder ini tidak berisi gambar atau PDF yang didukung.' : 'Pilih gambar atau PDF untuk dilampirkan.')
  if (pending.length + files.length > limits.maxFiles) return fail(`Pilihan ini berisi ${files.length} file yang didukung. Maksimal ${limits.maxFiles} lampiran dalam satu pertanyaan${pending.length ? `; sudah ada ${pending.length} lampiran` : ''}. Tidak ada file baru yang diunggah.`)
  const maxTotalBytes = Math.min(limits.maxTotalBytes ?? AGENT_ATTACHMENT_MAX_TOTAL_BYTES, AGENT_ATTACHMENT_MAX_TOTAL_BYTES)
  if (files.some(file => !file.size || file.size > (beforeCompression && agentAttachmentMime(file)?.startsWith('image/') ? 50 * 1024 * 1024 : Math.min(limits.maxFileBytes, maxTotalBytes)))) return fail(beforeCompression ? 'Gambar asli maksimal 50 MB; PDF maksimal 10 MB. Tidak ada file baru yang diunggah.' : 'Setiap file harus berisi data dan memenuhi batas total 10 MB. Tidak ada file baru yang diunggah.')
  if (!beforeCompression && files.some(file => agentAttachmentMime(file)?.startsWith('image/') && file.size > limits.maxImageBytes)) return fail(`Setiap gambar maksimal ${limits.maxImageBytes / (1024 * 1024)} MB. Pilih ulang atau perkecil gambar yang melebihi batas.`)
  const pendingBytes = pending.reduce((sum, file) => sum + file.size, 0)
  const fixedBytes = files.filter(file => !agentAttachmentMime(file)?.startsWith('image/')).reduce((sum, file) => sum + file.size, 0)
  if (beforeCompression && pendingBytes + fixedBytes >= maxTotalBytes && files.some(file => agentAttachmentMime(file)?.startsWith('image/'))) return fail('PDF dan lampiran yang sudah diunggah memenuhi batas total 10 MB. Kurangi pilihan sebelum menambahkan gambar.')
  const totalBytes = pendingBytes + files.reduce((sum, file) => sum + file.size, 0)
  if (!beforeCompression && totalBytes > maxTotalBytes) return fail(`Total seluruh lampiran maksimal ${maxTotalBytes / (1024 * 1024)} MB per kiriman. Gambar perlu dikompres atau pilihan dikurangi.`)
  return { files, skipped, folderName, error: null }
}

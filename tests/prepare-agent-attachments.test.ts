import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareAgentAttachments } from '../src/lib/prepare-agent-attachments.ts'
import { compressAgentImage } from '../src/lib/agent-image-compression.ts'
const MB = 1024 * 1024
const limits = { maxFiles: 100, maxFileBytes: 20 * MB, maxImageBytes: 10 * MB, maxTotalBytes: 10 * MB }
const file = (name: string, size: number) => { const result = new File(['fixture'], name); Object.defineProperty(result, 'size', { value: size }); Object.defineProperty(result, 'webkitRelativePath', { value: `Harga/${name}` }); return result }
const encoder = async (source: File, target: number) => file(source.name.replace(/\.[^.]+$/, '-terkompres.jpg'), Math.floor(target * 0.9))

test('12/14 originals above the budget are compressed sequentially before being allowed to upload', async () => {
  for (const count of [12, 14]) {
    let active = 0, peak = 0
    const original = Array.from({ length: count }, (_, index) => file(`harga-${index}.jpg`, 2 * MB))
    const prepared = await prepareAgentAttachments(original, 'folder', [], limits, () => {}, async (source, target) => {
      peak = Math.max(peak, ++active); await Promise.resolve(); const result = await encoder(source, target); active--; return result
    })
    assert.equal(prepared.files.length, count); assert(prepared.files.reduce((sum, file) => sum + file.size, 0) < 10 * MB)
    assert.equal(peak, 1); assert.equal(prepared.originalBytes, count * 2 * MB); assert(prepared.compressedCount > 0)
    assert(original.every(file => file.size === 2 * MB && !file.name.includes('terkompres')), 'local originals are unchanged')
  }
})

test('files already within the combined budget retain their exact original bytes', async () => {
  const original = [file('a.jpg', 2 * MB), file('b.png', 3 * MB)]
  const prepared = await prepareAgentAttachments(original, 'files', [], limits, () => {}, async () => { throw new Error('must not recompress') })
  assert.deepEqual(prepared.files, original); assert.equal(prepared.compressedCount, 0)
})

test('pending attachments and unmodified PDFs are subtracted from the shared budget', async () => {
  const pdf = file('acuan.pdf', 2 * MB), pending = [{ mime: 'image/jpeg', size: 3 * MB }]
  const prepared = await prepareAgentAttachments([pdf, file('a.jpg', 4 * MB), file('b.jpg', 4 * MB)], 'files', pending, limits, () => {}, encoder)
  assert.equal(prepared.files[0], pdf)
  assert(prepared.files.reduce((sum, file) => sum + file.size, pending[0].size) < 10 * MB)
})

test('compression failures never return a partial selection or silently discard files', async () => {
  await assert.rejects(prepareAgentAttachments([file('a.jpg', 8 * MB), file('b.jpg', 8 * MB)], 'files', [], limits, () => {}, async (source, target) => { if (source.name === 'b.jpg') throw new Error('quality floor'); return encoder(source, target) }), /b.jpg: quality floor.*Tidak ada file baru/)
  await assert.rejects(prepareAgentAttachments([file('a.jpg', 8 * MB), file('b.jpg', 8 * MB)], 'files', [], limits, () => {}, async () => file('bad.jpg', 11 * MB)), /hasil kompresi belum memenuhi/)
  await assert.rejects(prepareAgentAttachments([file('a.pdf', 6 * MB), file('b.pdf', 6 * MB)], 'files', [], limits, () => {}, encoder), /PDF/)
  await assert.rejects(prepareAgentAttachments([file('a.gif', 6 * MB), file('b.gif', 6 * MB)], 'files', [], limits, () => {}, encoder), /GIF/)
})

test('image dimension limits reject oversized rasters before decoding', async () => {
  const header = new Uint8Array(42), view = new DataView(header.buffer)
  header.set([137, 80, 78, 71, 13, 10, 26, 10]); view.setUint32(8, 13); header.set([73, 72, 68, 82], 12)
  view.setUint32(16, 100000); view.setUint32(20, 100000); header.set([73, 68, 65, 84], 37)
  await assert.rejects(compressAgentImage(new File([header], 'bomb.png'), MB), /32 megapiksel/)
})

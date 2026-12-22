import { compressAgentImage } from './agent-image-compression'
const worker = self as unknown as { onmessage: ((event: MessageEvent<{ file: File; targetBytes: number }>) => void) | null; postMessage: (value: unknown) => void }
worker.onmessage = event => {
  void compressAgentImage(event.data.file, event.data.targetBytes)
    .then(file => worker.postMessage({ file }))
    .catch(error => worker.postMessage({ error: error instanceof Error ? error.message : 'Kompresi gambar belum berhasil.' }))
}

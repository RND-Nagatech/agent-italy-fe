export type PriceRule = {
  family: 'young' | 'old' | 'bullion'; kind: 'sales' | 'buyback'; kadar: number | null; sourceCode: string;
  rate: number; maxRate: number | null; fee: number | null; feeType: 'nominal' | 'percent' | 'unknown'; condition: string; note: string;
  sourceRow?: string; printedKadar?: string; sourceLabel?: string;
  bullionProduct?: 'ANTAM_YEAR' | 'ANTAM_REDMARK' | 'ANTAM_RETRO' | 'EMAS_KITA' | 'EMASKU' | 'UBS' | 'LOTUS_ARCHI' | 'NAMED_PRODUCT' | 'OTHER_LM'; bullionYear?: number | null; bullionWeightGram?: number | null;
  bullionPriceBasis?: 'PER_GRAM' | 'PER_PIECE';
}
export type PriceReferenceSection = { date: string; batch?: number | null; effectiveFrom?: string | null; complete: boolean; warnings: string[]; rows: PriceRule[] }
export type PriceReference = PriceReferenceSection & { id: string; filename: string; sections?: PriceReferenceSection[] }
export type PriceAuditSelection = {
  windows: Array<{ date: string; fromTime: string; toTime: string; attachmentIds: string[] }>
  toleranceRp: number; buybackRatesFinal: boolean
  buybackAutoBatch?: boolean
  salesAutoBatch?: boolean
  salesMarketplaceOnly?: boolean
  kadarOverrides: Array<{ referenceId: string; rowIndex: number; kadar: number }>
}
export type PriceAuditScope = {
  handled: boolean; needsTime?: boolean; needsDate?: boolean; dateConflict?: boolean
  buybackAutoBatch?: boolean
  salesAutoBatch?: boolean
  references?: PriceReference[]; windows?: PriceAuditSelection['windows']; selection?: PriceAuditSelection
}
export type PriceReadStatus = {
  id: string; status: 'queued' | 'reading' | 'complete' | 'error'; message: string
  elapsedMs: number; handled?: boolean; reference?: PriceReference
}
export function dailyPriceWindows(references: PriceReference[]): PriceAuditSelection['windows'] {
  const dates = [...new Set(references.map(ref => ref.date))]
  return dates.map(date => ({ date, fromTime: '00:00', toTime: '24:00', attachmentIds: [...new Set(references.filter(ref => ref.date === date).map(ref => ref.id))] }))
}
export const dailyBuybackWindows = dailyPriceWindows
type PriceReadRequest = <T>(path: string, options?: { method?: string; body?: string; signal?: AbortSignal }) => Promise<T>
export type PriceReadBatch = {
  id: string; sessionId: string; prompt: string; status: 'reading' | 'complete' | 'error'
  total: number; completed: number; failed: number; reading: number; queued: number; elapsedMs: number; createdAt: string
  items: Array<{ id: string; filename: string; mime: string; size: number; createdAt: string; jobId?: string; status: PriceReadStatus['status']; message: string; handled?: boolean }>
}
const readPause = (milliseconds: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const onAbort = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(signal?.reason) }
  const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, milliseconds)
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) onAbort()
})
export async function readPriceBatch(
  input: { sessionId: string; attachmentIds: string[]; prompt: string; batchId?: string; retryFailed?: boolean },
  request: PriceReadRequest, progress: (batch: PriceReadBatch) => void = () => {}, signal?: AbortSignal,
  pause: (milliseconds: number, signal?: AbortSignal) => Promise<void> = readPause,
): Promise<PriceReadBatch> {
  const retryBody = input.retryFailed ? JSON.stringify({ requestId: crypto.randomUUID() }) : undefined
  // Batch creation is idempotent on the server, so an interrupted POST is safe to retry.
  const retryRequest = async (path: string, options?: { method?: string; body?: string }) => {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted()
      try { return await request<PriceReadBatch>(path, { ...options, signal }) }
      catch (error) {
        const status = diagnosticHttpStatus(error)
        if (signal?.aborted || attempt >= 4 || !(error instanceof TypeError || status === 0 || status === 429 || status !== undefined && status >= 500)) throw error
        await pause(Math.min(30_000, 2000 * 2 ** attempt) + Math.floor(Math.random() * 500), signal)
      }
    }
  }
  let batch = input.batchId
    ? await retryRequest(`/agent/price-audit/read-batches/${input.batchId}${input.retryFailed ? '/retry' : ''}`, input.retryFailed ? { method: 'POST', body: retryBody } : undefined)
    : await retryRequest('/agent/price-audit/read-batches', { method: 'POST', body: JSON.stringify({ sessionId: input.sessionId, attachmentIds: input.attachmentIds, prompt: input.prompt }) })
  progress(batch)
  const deadline = Date.now() + 2 * 60 * 60 * 1000
  while (batch.status === 'reading') {
    if (Date.now() >= deadline) throw new Error('Pembacaan masih berjalan di server. Lanjutkan pemeriksaan dari pesan ini nanti.')
    await pause(typeof document !== 'undefined' && document.hidden ? 8000 : 3000, signal)
    batch = await retryRequest(`/agent/price-audit/read-batches/${batch.id}`)
    progress(batch)
  }
  return batch
}
export async function readPriceAttachment(
  sessionId: string, attachmentId: string, request: PriceReadRequest,
  progress: (status: PriceReadStatus) => void = () => {},
  pause: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 1500)),
) {
  let stage: 'start' | 'poll' = 'start'
  let jobId: string | undefined
  const startedAt = Date.now()
  let state: PriceReadStatus
  try {
    state = await request<PriceReadStatus>('/agent/price-audit/reads', { method: 'POST', body: JSON.stringify({ sessionId, attachmentId }) })
  } catch (error) {
    console.error('[price-read-diagnostic]', { event: 'request_failed', stage, statusCode: diagnosticHttpStatus(error), errorName: error instanceof Error ? error.name : 'UnknownError', elapsedMs: Date.now() - startedAt })
    throw error
  }
  jobId = state.id
  let lastStatus: PriceReadStatus['status'] | undefined
  const logState = (next: PriceReadStatus) => {
    if (next.status === lastStatus) return
    lastStatus = next.status
    console.info('[price-read-diagnostic]', { event: 'job_state', jobId, status: next.status, elapsedMs: next.elapsedMs })
  }
  logState(state)
  // Covers four PDF pages with bounded provider retries, plus time in the queue.
  const deadline = Date.now() + 20 * 60 * 1000
  while (state.status === 'queued' || state.status === 'reading') {
    progress(state)
    if (Date.now() >= deadline) {
      console.error('[price-read-diagnostic]', { event: 'job_timeout', jobId, elapsedMs: Date.now() - startedAt })
      throw new Error('Pembacaan belum selesai. Coba lagi untuk melanjutkan file yang sama.')
    }
    await pause()
    stage = 'poll'
    try {
      state = await request<PriceReadStatus>(`/agent/price-audit/reads/${state.id}`)
    } catch (error) {
      console.error('[price-read-diagnostic]', { event: 'request_failed', stage, jobId, statusCode: diagnosticHttpStatus(error), errorName: error instanceof Error ? error.name : 'UnknownError', elapsedMs: Date.now() - startedAt })
      throw error
    }
    logState(state)
  }
  progress(state)
  if (state.status === 'error') {
    console.error('[price-read-diagnostic]', { event: 'job_failed', jobId, elapsedMs: state.elapsedMs, message: state.message })
    throw new Error(state.message)
  }
  console.info('[price-read-diagnostic]', { event: 'job_completed', jobId, handled: state.handled, elapsedMs: state.elapsedMs })
  return state
}
function diagnosticHttpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined
  return typeof error.status === 'number' ? error.status : undefined
}
export function shouldCheckPriceAttachments(text: string, count: number) {
  return count > 0 && !/\b(?:mutasi|rekening|bank|bca|bri|bni|mandiri)\b/i.test(text)
}
export async function resolveChatPriceScope(
  attachmentIds: string[],
  resolve: (ids: string[]) => Promise<PriceAuditScope>,
  progress: (completed: number, total: number) => void = () => {},
): Promise<PriceAuditScope> {
  let completed = 0
  const results: PriceAuditScope[] = []
  const failures: unknown[] = []
  // Separate HTTP requests prevent several extraction calls accumulating
  // behind a single reverse-proxy timeout. Final composition reads the cache.
  for (let i = 0; i < attachmentIds.length; i += 2) {
    const batch = await Promise.allSettled(attachmentIds.slice(i, i + 2).map(async id => {
      try { return await resolve([id]) }
      finally { progress(++completed, attachmentIds.length) }
    }))
    failures.push(...batch.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => result.reason))
    results.push(...batch.filter((result): result is PromiseFulfilledResult<PriceAuditScope> => result.status === 'fulfilled').map(result => result.value))
  }
  if (failures.length) throw new Error(`${failures.length} file belum berhasil dibaca. File lain tetap diproses dan tersimpan. ${failures[0] instanceof Error ? failures[0].message : ''}`.trim())
  if (!results.some(result => result.handled)) return { handled: false }
  if (results.some(result => !result.handled)) throw new Error('Pisahkan file harga penjualan/buyback dari lampiran lain. Semua lampiran tetap tersedia.')
  return attachmentIds.length === 1 ? results[0] : resolve(attachmentIds)
}
export function isPriceAuditQuery(text: string) {
  return /\b(?:cek|check|periksa|pemeriksaan|cocokkan|audit|validasi|rekonsiliasi)\b/i.test(text)
    && /\b(?:penjualan|marketplace|harga\s+online|buy\s*back|harga\s+emas)\b/i.test(text)
    && /\b(?:acuan|file|lampiran|data\s+saya|harga|buy\s*back)\b/i.test(text)
    && !/\b(?:mutasi|rekening|bank)\b/i.test(text)
}

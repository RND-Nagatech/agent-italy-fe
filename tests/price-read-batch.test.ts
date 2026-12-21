import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readPriceBatch, resolveChatPriceScope, type PriceReadBatch } from '../src/lib/price-audit.ts'

const state = (overrides: Partial<PriceReadBatch> = {}): PriceReadBatch => ({ id: 'batch', sessionId: 'session', prompt: 'cek harga', status: 'reading', total: 14, completed: 0, failed: 0, reading: 2, queued: 12, elapsedMs: 0, createdAt: '2026-12-21', items: [], ...overrides })
const input = { sessionId: 'session', prompt: 'cek harga', attachmentIds: Array.from({ length: 14 }, (_, i) => String(i)) }
const instant = async () => {}

test('all 100 files are queued in one idempotent submission; one poll tracks the folder', async () => {
  const requests: string[] = [], progress: number[] = []
  const ids = Array.from({ length: 100 }, (_, i) => String(i))
  const request = async <T>(path: string, options?: { method?: string; body?: string }): Promise<T> => {
    requests.push(path)
    if (options?.method === 'POST') { assert.deepEqual(JSON.parse(options.body!).attachmentIds, ids); return state({ total: 100, queued: 98 }) as T }
    return state({ status: 'complete', total: 100, completed: 100, reading: 0, queued: 0 }) as T
  }
  const result = await readPriceBatch({ ...input, attachmentIds: ids }, request, batch => progress.push(batch.completed), undefined, instant)
  assert.equal(result.completed, 100)
  assert.deepEqual(requests, ['/agent/price-audit/read-batches', '/agent/price-audit/read-batches/batch'])
  assert.deepEqual(progress, [0, 100])
})

test('a failed file does not stop polling until all other files finish', async () => {
  const responses = [state({ completed: 1, failed: 1, queued: 10 }), state({ completed: 6, failed: 1, queued: 5 }), state({ status: 'error', completed: 13, failed: 1, queued: 0, reading: 0 })]
  const result = await readPriceBatch(input, async <T>() => responses.shift() as T, () => {}, undefined, instant)
  assert.equal(result.completed, 13); assert.equal(result.failed, 1); assert.equal(responses.length, 0)
})

test('resuming a stored batch reads its status; retry requests target only the failed-file endpoint', async () => {
  const calls: string[] = []
  const request = async <T>(path: string, options?: { method?: string }): Promise<T> => { calls.push(`${options?.method ?? 'GET'} ${path}`); return state({ status: 'complete', completed: 14, queued: 0, reading: 0 }) as T }
  await readPriceBatch({ ...input, batchId: 'saved' }, request, () => {}, undefined, instant)
  await readPriceBatch({ ...input, batchId: 'saved', retryFailed: true }, request, () => {}, undefined, instant)
  assert.deepEqual(calls, ['GET /agent/price-audit/read-batches/saved', 'POST /agent/price-audit/read-batches/saved/retry'])
})

test('temporary throttling backs off and keeps the same persisted batch', async () => {
  let posts = 0, gets = 0
  const delays: number[] = []
  const result = await readPriceBatch(input, async <T>(_path: string, options?: { method?: string }): Promise<T> => {
    if (options?.method === 'POST') { posts++; return state() as T }
    if (++gets === 1) throw Object.assign(new Error('temporarily throttled'), { status: 429 })
    return state({ status: 'complete', completed: 14, queued: 0, reading: 0 }) as T
  }, () => {}, undefined, async milliseconds => { delays.push(milliseconds) })
  assert.equal(result.completed, 14); assert.equal(posts, 1); assert.equal(gets, 2)
  assert(delays.some(milliseconds => milliseconds >= 2000 && milliseconds < 2500))
})

test('cancelling the browser watcher never sends a server cancellation or a second upload', async () => {
  const controller = new AbortController(), calls: string[] = []
  await assert.rejects(readPriceBatch(input, async <T>(path: string) => { calls.push(path); return state() as T }, () => { controller.abort(new Error('page closed')) }, controller.signal, async (_ms, signal) => { signal?.throwIfAborted() }), /page closed/)
  assert.deepEqual(calls, ['/agent/price-audit/read-batches'])
})

test('legacy composition also attempts every file and withholds a report after partial failure', async () => {
  const attempted: string[] = []
  await assert.rejects(resolveChatPriceScope(['a', 'b', 'c', 'd', 'e'], async ids => { assert.equal(ids.length, 1); attempted.push(ids[0]); if (ids[0] === 'a') throw new Error('fixture failed'); return { handled: true } }), /1 file belum berhasil/)
  assert.deepEqual(attempted, ['a', 'b', 'c', 'd', 'e'])
})

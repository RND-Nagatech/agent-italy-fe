import type { PriceReadBatch } from '../lib/price-audit'
import './PriceReadBatchProgress.css'

export function PriceReadBatchProgress({ batch }: { batch: PriceReadBatch }) {
  const finished = batch.completed + batch.failed
  return <section className="price-read-batch" aria-label="Progres pembacaan folder">
    <div role="status" aria-live="polite"><strong>{batch.completed} dari {batch.total} file selesai dibaca</strong><span>{batch.failed} gagal · {batch.reading} diproses · {batch.queued} menunggu</span></div>
    <progress max={batch.total} value={finished} aria-label={`${finished} dari ${batch.total} file selesai diproses`} />
    {batch.status === 'reading' && <p>Proses tetap berjalan di server saat halaman ditutup. Buka kembali room ini untuk melanjutkan pemeriksaan.</p>}
    {batch.failed > 0 && <p>File lain tetap diproses. Laporan lengkap menunggu semua file acuan berhasil dibaca.</p>}
    <details><summary>Lihat status setiap file</summary><ul>{batch.items.map(file => <li key={file.id}><strong>{file.filename}</strong><span className={file.status === 'error' ? 'is-error' : ''}>{file.message}</span></li>)}</ul></details>
  </section>
}

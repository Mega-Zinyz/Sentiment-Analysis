import { Pipe, PipeTransform } from '@angular/core';

const LABELS: Record<string, string> = {
  uploading: 'Mengunggah', uploaded: 'Terunggah', labeling: 'Pelabelan', needs_labeling: 'Pelabelan',
  pending: 'Menunggu', queued: 'Antre', processing: 'Diproses', completed: 'Selesai', failed: 'Gagal',
  error: 'Gagal', paused: 'Dijeda', suspended: 'Tertunda', cancelled: 'Dibatalkan',
  active: 'Aktif', expired: 'Kedaluwarsa', archived: 'Diarsipkan',
  positive: 'Positif', negative: 'Negatif', neutral: 'Netral'
};

/** Menerjemahkan nilai status dan kelas sentimen dari API untuk ditampilkan. */
@Pipe({ name: 'statusLabel', standalone: true })
export class StatusLabelPipe implements PipeTransform {
  transform(status: string | null | undefined): string {
    return status ? LABELS[status.toLowerCase()] ?? status.replace(/_/g, ' ') : '';
  }
}

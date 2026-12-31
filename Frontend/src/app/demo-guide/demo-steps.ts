export interface DemoStep {
  title: string;
  text: string;
  /** Halaman tujuan; `:id` diganti id analisis contoh. Kosong bila melanjutkan halaman yang sama. */
  path?: string;
  query?: Record<string, string>;
  /** Bagian halaman yang disorot. */
  target: string;
  /** Tombol yang diklik saat pengunjung memilih "Lakukan". Pengunjung juga boleh mengkliknya sendiri. */
  click?: string;
  /** Panduan maju sendiri setelah elemen ini muncul. Wajib ada bila `click` diisi. */
  done?: string;
}

export interface DemoPart {
  name: string;
  steps: DemoStep[];
}

const INSIGHTS = '/analysis-insights/:id';
const HISTORY = '/analysis-history';
const UPLOAD_BUTTON = '.upload-step .form-actions .btn-primary:not(:disabled)';
const NEW_SESSION = '.session-card[data-name="Data Contoh"][data-status="uploaded"]';

export const DEMO_PARTS: DemoPart[] = [
  {
    name: 'Lihat hasil',
    steps: [
      {
        title: 'Riwayat analisis',
        text: 'Setiap analisis tersimpan di sini. Contoh ini berisi 2.392 tweet tentang Indonesia Emas 2045, lengkap dengan jumlah positif, negatif, dan netral.',
        path: HISTORY,
        target: '.analysis-card:last-child'
      },
      {
        title: 'Ringkasan sentimen',
        text: 'Halaman Wawasan merangkum satu analisis. Kartu terakhir menunjukkan seberapa yakin model terhadap tebakannya.',
        path: INSIGHTS,
        query: { tab: 'charts' },
        target: '.summary-cards'
      },
      {
        title: 'Grafik',
        text: 'Sebaran sentimen, tingkat keyakinan, perubahan sentimen sepanjang data, dan panjang teks.',
        path: INSIGHTS,
        query: { tab: 'charts' },
        target: '.charts-grid'
      },
      {
        title: 'Kata yang sering muncul',
        text: 'Word cloud bisa diunduh sebagai PNG. Di bawahnya ada kata kunci untuk tiap sentimen.',
        path: INSIGHTS,
        query: { tab: 'words' },
        target: '.tab-pane.active'
      },
      {
        title: 'Statistik',
        text: 'Waktu proses, statistik keyakinan, dan jumlah prediksi yang kuat atau masih ragu.',
        path: INSIGHTS,
        query: { tab: 'stats' },
        target: '.stats-grid'
      },
      {
        title: 'Pasangan kata',
        text: 'N-gram menampilkan dua atau tiga kata yang sering muncul bersama, sehingga konteksnya lebih jelas daripada satu kata.',
        path: INSIGHTS,
        query: { tab: 'ngrams' },
        target: '.ngrams-grid'
      },
      {
        title: 'Seberapa baik modelnya',
        text: 'Model dinilai pada 20% data yang tidak dipakai melatih. Tabel ini memuat akurasi, precision, recall, F1, dan confusion matrix.',
        path: HISTORY,
        query: { detail: ':id' },
        target: '.hist-metrics-panel'
      },
      {
        title: 'Dibandingkan dengan model lain',
        text: 'Model utama dibandingkan dengan MultinomialNB pada data uji yang sama. Perhatikan F1 kelas netral, kelas yang datanya paling sedikit.',
        path: HISTORY,
        query: { detail: ':id' },
        target: '.hist-comparison-panel'
      },
      {
        title: 'Diperiksa oleh manusia',
        text: 'Sistem memilih 200 tweet acak untuk Anda nilai tanpa melihat tebakan model. Setelah 10 tweet, akurasinya mulai muncul.',
        path: INSIGHTS,
        query: { tab: 'validation' },
        target: '.val-label-card'
      }
    ]
  },
  {
    name: 'Coba analisis',
    steps: [
      {
        title: 'Pilih sumber data',
        text: 'Data bisa diambil dari X lewat crawler, atau diunggah sebagai TXT, CSV, TSV, dan Excel. Kali ini kita unggah.',
        path: '/analysis',
        query: { mode: 'choose' },
        target: '.mode-cards'
      },
      {
        title: 'Isi data contoh',
        text: 'Tombol ini mengisi formulir dengan 660 tweet contoh. Di dalamnya sengaja ada duplikat, nama akun, dan tautan untuk dibersihkan nanti.',
        path: '/analysis',
        query: { mode: 'upload' },
        target: '.sample-data',
        click: '.sample-data button',
        done: UPLOAD_BUTTON
      },
      {
        title: 'Unggah',
        text: 'Data dikirim ke server dan disimpan sebagai sesi baru.',
        target: '.upload-step .form-actions',
        click: UPLOAD_BUTTON,
        done: NEW_SESSION
      },
      {
        title: 'Buka sesinya',
        text: 'Sesi "Data Contoh" sudah siap. Pekerjaan yang tertunda bisa dilanjutkan dari daftar ini.',
        target: NEW_SESSION,
        click: `${NEW_SESSION} .btn-continue`,
        done: '.cleaning .actions .btn-secondary:not(:disabled)'
      },
      {
        title: 'Bersihkan data',
        text: 'Duplikat dibuang, lalu nama akun dan tautan dihapus. Jumlahnya terlihat sebelum Anda menerapkannya.',
        target: '.cleaning',
        click: '.cleaning .actions .btn-secondary',
        done: '.cleaning .done'
      },
      {
        title: 'Pilih cara melabeli',
        text: 'Label bisa dibuat otomatis dengan kamus InSet, memakai library kata sendiri, atau satu per satu secara manual.',
        target: '.method-inset',
        click: '.method-inset .method-btn',
        done: '.inset-panel'
      },
      {
        title: 'Labeli otomatis',
        text: 'Tiap tweet diberi skor dari kata-katanya. Skor di antara dua batas ini dianggap netral, dan batasnya bisa diubah.',
        target: '.inset-actions',
        click: '.inset-actions .btn-primary',
        done: '.inset-distribution'
      },
      {
        title: 'Latih dan prediksi',
        text: 'Ini sebaran labelnya. Berikutnya model dilatih, dinilai, lalu memprediksi semua tweet. Prosesnya kurang dari satu menit.',
        target: '.inset-distribution',
        click: '.inset-distribution > .btn-primary',
        done: '.official-metrics-panel'
      },
      {
        title: 'Hasilnya jadi',
        text: 'Analisis selesai dan masuk ke Riwayat. Akurasinya lebih rendah daripada contoh sebelumnya karena model hanya belajar dari 600 tweet, bukan 2.392.',
        target: '.official-metrics-panel'
      }
    ]
  },
  {
    name: 'Fitur lain',
    steps: [
      {
        title: 'Crawler',
        text: 'Mengumpulkan tweet menurut kata kunci dan rentang tanggal, lalu mengirimnya langsung ke analisis. Dinonaktifkan di akun demo karena membutuhkan akun X.',
        path: '/crawler',
        target: '.page-header'
      },
      {
        title: 'Data latih',
        text: 'Kumpulan kata dan tweet berlabel yang bisa dipakai ulang untuk melatih model, beserta penilaian mutunya.',
        path: '/train-data',
        target: '.metrics-section'
      }
    ]
  }
];

const [DEMO_RESULTS, DEMO_ANALYSIS, DEMO_FEATURES] = DEMO_PARTS.map(({ steps }) => steps);

/** Panduan untuk pengguna terdaftar: akunnya masih kosong, jadi mulai dari membuat analisis. */
export const USER_PARTS: DemoPart[] = [
  {
    name: 'Analisis pertama',
    steps: [
      ...DEMO_ANALYSIS.slice(0, -1),
      {
        ...DEMO_ANALYSIS[DEMO_ANALYSIS.length - 1],
        text: 'Analisis pertama Anda selesai dan masuk ke Riwayat. Data contoh ini boleh dihapus dari sana kapan saja.'
      }
    ]
  },
  {
    name: 'Baca hasil',
    steps: [
      {
        ...DEMO_RESULTS[0],
        text: 'Setiap analisis tersimpan di sini, yang terbaru di atas, lengkap dengan jumlah positif, negatif, dan netral.',
        target: '.analysis-card'
      },
      ...DEMO_RESULTS.slice(1)
    ]
  },
  {
    name: 'Fitur lain',
    steps: [
      {
        title: 'Hubungkan akun X',
        text: 'Crawler mengambil tweet dengan sesi login X milik Anda. Tempel cookie-nya di sini; caranya ada di bawah kotak ini.',
        path: '/profile',
        query: { tab: 'crawler-access' },
        target: '.cookie-status-card'
      },
      {
        ...DEMO_FEATURES[0],
        text: 'Setelah akun X terhubung, kumpulkan tweet menurut kata kunci dan rentang tanggal di sini, lalu kirim langsung ke analisis.'
      },
      DEMO_FEATURES[1]
    ]
  }
];

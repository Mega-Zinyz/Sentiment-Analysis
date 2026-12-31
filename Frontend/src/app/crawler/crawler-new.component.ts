import { Component, OnInit, OnDestroy } from '@angular/core';
import { StatusLabelPipe } from '../shared/status-label.pipe';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink, Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { lastValueFrom } from 'rxjs';
import { AuthService } from '../services/auth.service';
import { environment } from '../../environments/environment';
import { io, Socket } from 'socket.io-client';

interface CrawlerCollection {
  id?: number;
  collectionId: string;
  name: string;
  description?: string;
  keywords?: string[];
  status: string;
  tweetCount: number;
  totalTarget?: number;
  totalCollected?: number;
  tweetDateMin?: string | null;
  tweetDateMax?: string | null;
  createdAt: string;
  updatedAt: string;
}

interface CrawlJob {
  jobId: string;
  keyword: string;
  status: 'queued' | 'processing' | 'completed' | 'failed' | 'suspended' | 'error' | 'cancelled';
  targetCount: number;
  collectedCount: number;
  progress: number;
  statusMessage?: string | null;
  createdAt: string;
  updatedAt?: string | null;
  completedAt?: string | null;
  sinceDate?: string | null;
  untilDate?: string | null;
}

type JobSortKey = 'sinceDate' | 'collectedCount';

interface LiveLog {
  time: string;
  message: string;
  type: 'info' | 'success' | 'error' | 'progress';
}

@Component({
  selector: 'app-crawler-new',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, StatusLabelPipe],
  templateUrl: './crawler-new.component.html',
  styleUrls: ['./crawler-new.component.css']
})
export class CrawlerNewComponent implements OnInit, OnDestroy {
  currentView: 'collections' | 'collection-detail' = 'collections';

  // Collections
  collections: CrawlerCollection[] = [];
  selectedCollection: CrawlerCollection | null = null;
  isLoadingCollections = false;

  // Create collection modal
  showCreateDialog = false;
  newCollectionName = '';
  newCollectionDescription = '';
  newCollectionKeywords = '';

  // Edit collection modal
  showEditDialog = false;
  editCollectionName = '';
  editCollectionDescription = '';
  editCollectionKeywords = '';
  editingCollection: CrawlerCollection | null = null;

  // Crawl form (embedded in collection detail)
  showCrawlForm = false;
  crawlKeywords: string[] = [];
  crawlKeywordInput = '';
  filterRetweets = true;
  langId = false;
  targetCount = 100;
  sinceDate = '';
  untilDate = '';
  today = new Date().toISOString().slice(0, 10);
  isSubmitting = false;

  // Cookie-based login status
  cookieStatus: { hasCookies: boolean; count: number; updatedAt?: string } | null = null;
  credentialsLoaded = false;

  // Live monitor (WebSocket)
  liveJob: CrawlJob | null = null;

  // Per-job log history: jobId → log entries. 'system' key = connection-level messages.
  jobLogs: { [jobId: string]: LiveLog[] } = {};
  // Which job's log is currently shown in the panel (null = follow liveJob)
  viewingJobId: string | null = null;

  // Collection tweets
  collectionTweets: any[] = [];
  collectionPage = 1;
  collectionTotalPages = 1;
  collectionTotalTweets = 0;
  isLoadingTweets = false;

  // Job history
  jobs: CrawlJob[] = [];
  jobSearchQuery = '';
  jobsPage = 1;
  readonly jobsPageSize = 8;
  /** null = urutan dari server: kiriman terbaru di atas, bulan demi bulan. */
  jobSort: { key: JobSortKey; direction: 1 | -1 } | null = null;

  // Tweet bulk selection
  selectedTweetIds = new Set<number>();

  // Jump to page
  jumpPageInput = 1;

  socket: Socket | null = null;
  successMessage = '';
  private submitCooldownUntil = 0;
  errorMessage = '';

  // Send to analysis
  isSendingToAnalysis = false;
  isExportingExcel = false;

  // Confirm modal
  confirmModal = {
    visible: false,
    title: '',
    message: '',
    resolve: null as ((val: boolean) => void) | null,
  };

  constructor(private http: HttpClient, private authService: AuthService, private router: Router) {}

  private showConfirm(title: string, message: string): Promise<boolean> {
    return new Promise(resolve => {
      this.confirmModal = { visible: true, title, message, resolve };
    });
  }

  onConfirmOk() {
    this.confirmModal.visible = false;
    this.confirmModal.resolve?.(true);
  }

  onConfirmCancel() {
    this.confirmModal.visible = false;
    this.confirmModal.resolve?.(false);
  }

  ngOnInit() {
    this.initializeWebSocket();
    this.loadCollections();
    this.loadCrawlerCredentials();
  }

  ngOnDestroy() {
    if (this.socket) this.socket.disconnect();
  }

  private async loadCrawlerCredentials() {
    try {
      this.cookieStatus = await lastValueFrom(
        this.http.get<any>(`${environment.apiUrl}/profile/cookies/status`)
      );
    } catch {
      this.cookieStatus = { hasCookies: false, count: 0 };
    } finally {
      this.credentialsLoaded = true;
    }
  }

  // ============ WEBSOCKET ============

  private initializeWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const baseUrl = `${protocol}//${window.location.host}`;

    this.socket = io(baseUrl, {
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionAttempts: 10
    });

    this.socket.on('connect', () => {
      // Authenticate socket so backend knows which user room to emit to
      const token = localStorage.getItem('token');
      if (token) this.socket!.emit('authenticate', { token });
      this.addLog('Terhubung ke server monitoring', 'system');
    });

    this.socket.on('disconnect', () => {
      this.addLog('Koneksi monitoring terputus', 'system');
    });

    this.socket.on('crawler:job_started', (data: any) => {
      // Auto-switch log panel to this new job
      this.viewingJobId = data.jobId;
      this.addLog(`Job dimulai: "${data.keyword}" (target: ${data.targetCount} tweets)`, 'info', data.jobId);
      this.loadCollections();
    });

    this.socket.on('crawler:job_progress', (data: any) => {
      if (this.liveJob && this.liveJob.jobId === data.jobId) {
        this.liveJob = {
          ...this.liveJob,
          collectedCount: data.collected,
          targetCount: data.total,
          progress: data.progress,
          status: 'processing'
        };
      }
      this.addLog(
        data.statusMessage || `${data.collected}/${data.total} tweets terkumpul (${data.progress}%)`,
        'progress',
        data.jobId
      );
    });

    this.socket.on('crawler:job_completed', (data: any) => {
      if (this.liveJob && this.liveJob.jobId === data.jobId) {
        this.liveJob = { ...this.liveJob, status: 'completed', progress: 100, collectedCount: data.collectedCount };
      }
      this.addLog(data.message || `Selesai! ${data.collectedCount} tweet terkumpul.`, 'success', data.jobId);
      this.loadCollections();
      if (this.selectedCollection) {
        this.loadCollectionTweets(this.selectedCollection.collectionId, 1);
        this.loadCollectionJobs();
      }
    });

    this.socket.on('crawler:job_failed', (data: any) => {
      if (this.liveJob && this.liveJob.jobId === data.jobId) {
        this.liveJob = { ...this.liveJob, status: data.collectedCount ? 'suspended' : 'failed' };
      }
      this.addLog(`Job terhenti: ${data.error || 'penyebab tidak diketahui'}`, 'error', data.jobId);
      this.loadCollections();
      this.loadCollectionJobs();
    });

    this.socket.on('crawler:job_cancelled', (data: any) => {
      if (this.liveJob && this.liveJob.jobId === data.jobId) {
        this.liveJob = { ...this.liveJob, status: 'cancelled' };
      }
      if (data.collectedCount !== undefined) {
        this.addLog(`Job dibatalkan (${data.collectedCount} tweet tersimpan)`, 'error', data.jobId);
      }
      this.loadCollectionJobs();
    });
  }

  // jobId = undefined → 'system' bucket (connect/disconnect messages)
  private addLog(message: string, type: LiveLog['type'] | 'system', jobId?: string) {
    const key = jobId || 'system';
    const logType: LiveLog['type'] = (type === 'system') ? 'info' : type;
    const time = new Date().toLocaleTimeString('id-ID', {
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    const entry: LiveLog = { time, message, type: logType };
    const existing = this.jobLogs[key] || [];
    this.jobLogs = { ...this.jobLogs, [key]: [entry, ...existing].slice(0, 200) };
  }

  // Logs shown in the panel: follow viewingJobId, or liveJob, or system messages
  get activeLogs(): LiveLog[] {
    const key = this.viewingJobId || this.liveJob?.jobId || 'system';
    return this.jobLogs[key] || [];
  }

  // Called from the jobs history table to view a specific job's log
  viewJobLog(jobId: string) {
    this.viewingJobId = jobId;
  }

  clearLog() {
    const key = this.viewingJobId || this.liveJob?.jobId || 'system';
    const { [key]: _removed, ...rest } = this.jobLogs;
    this.jobLogs = rest;
  }

  // ============ COLLECTIONS ============

  async loadCollections() {
    try {
      this.isLoadingCollections = true;
      const response = await lastValueFrom(
        this.http.get<any>(`${environment.apiUrl}/crawler/collections`)
      );
      if (response?.success) {
        this.collections = response.collections;
      }
    } catch {
      this.setError('Gagal memuat daftar database crawling');
    } finally {
      this.isLoadingCollections = false;
    }
  }

  openCreateDialog() {
    this.showCreateDialog = true;
    this.newCollectionName = '';
    this.newCollectionDescription = '';
    this.newCollectionKeywords = '';
  }

  async createCollection() {
    if (!this.newCollectionName.trim()) {
      this.setError('Nama database harus diisi');
      return;
    }
    try {
      const keywords = this.newCollectionKeywords
        .split(',')
        .map(k => k.trim())
        .filter(k => k);

      const response = await lastValueFrom(
        this.http.post<any>(`${environment.apiUrl}/crawler/collections`, {
          name: this.newCollectionName,
          description: this.newCollectionDescription,
          keywords
        })
      );

      if (response?.success) {
        this.setSuccess('Database crawling berhasil dibuat!');
        this.showCreateDialog = false;
        await this.loadCollections();
        const newCol = this.collections.find(c => c.name === this.newCollectionName) || this.collections[0];
        if (newCol) this.openCollection(newCol);
      }
    } catch (error: any) {
      this.setError(error?.error?.error || 'Gagal membuat database');
    }
  }

  openEditDialog(col: CrawlerCollection, event: Event) {
    event.stopPropagation();
    this.editingCollection = col;
    this.editCollectionName = col.name;
    this.editCollectionDescription = col.description || '';
    this.editCollectionKeywords = (col.keywords || []).join(', ');
    this.showEditDialog = true;
  }

  async saveEditCollection() {
    if (!this.editCollectionName.trim() || !this.editingCollection) return;
    try {
      const keywords = this.editCollectionKeywords
        .split(',').map(k => k.trim()).filter(k => k);
      await lastValueFrom(
        this.http.put<any>(`${environment.apiUrl}/crawler/collections/${this.editingCollection.collectionId}`, {
          name: this.editCollectionName.trim(),
          description: this.editCollectionDescription,
          keywords
        })
      );
      this.setSuccess('Database berhasil diperbarui');
      this.showEditDialog = false;
      await this.loadCollections();
      if (this.selectedCollection?.collectionId === this.editingCollection.collectionId) {
        const updated = this.collections.find(c => c.collectionId === this.editingCollection!.collectionId);
        if (updated) this.selectedCollection = updated;
      }
    } catch (e: any) {
      this.setError(e?.error?.error || 'Gagal memperbarui database');
    }
  }

  async deleteCollection(col: CrawlerCollection, event: Event) {
    event.stopPropagation();
    if (!await this.showConfirm('Hapus Collection', `Hapus database "${col.name}" beserta semua tweet di dalamnya?`)) return;
    try {
      await lastValueFrom(
        this.http.delete<any>(`${environment.apiUrl}/crawler/collections/${col.collectionId}`)
      );
      this.setSuccess('Database berhasil dihapus');
      if (this.selectedCollection?.collectionId === col.collectionId) {
        this.currentView = 'collections';
        this.selectedCollection = null;
      }
      await this.loadCollections();
    } catch (e: any) {
      this.setError(e?.error?.error || 'Gagal menghapus database');
    }
  }

  async deleteTweet(tweetId: number) {
    if (!this.selectedCollection) return;
    if (!await this.showConfirm('Hapus Tweet', 'Hapus tweet ini dari database?')) return;
    try {
      await lastValueFrom(
        this.http.delete<any>(
          `${environment.apiUrl}/crawler/collections/${this.selectedCollection.collectionId}/tweets/${tweetId}`
        )
      );
      this.collectionTweets = this.collectionTweets.filter(t => t.id !== tweetId);
      this.selectedTweetIds.delete(tweetId);
      if (this.selectedCollection) this.selectedCollection.tweetCount = Math.max(0, this.selectedCollection.tweetCount - 1);
    } catch (e: any) {
      this.setError(e?.error?.error || 'Gagal menghapus tweet');
    }
  }

  async openCollection(collection: CrawlerCollection) {
    this.selectedCollection = collection;
    this.currentView = 'collection-detail';
    this.showCrawlForm = false;
    this.collectionTweets = [];
    this.collectionPage = 1;
    this.liveJob = null;
    this.viewingJobId = null;

    this.addLog(`Membuka: ${collection.name}`, 'info');

    await Promise.all([
      this.loadCollectionDetail(collection.collectionId),
      this.loadCollectionTweets(collection.collectionId, 1),
      this.loadCollectionJobs()
    ]);
  }

  private async loadCollectionDetail(collectionId: string) {
    try {
      const response = await lastValueFrom(
        this.http.get<any>(`${environment.apiUrl}/crawler/collections/${collectionId}`)
      );
      if (response?.success && this.selectedCollection) {
        this.selectedCollection = { ...this.selectedCollection, ...response.collection };
      }
    } catch {
      // Non-critical
    }
  }

  async loadCollectionTweets(collectionId: string, page: number) {
    try {
      this.isLoadingTweets = true;
      this.collectionPage = page;
      this.selectedTweetIds.clear();
      const response = await lastValueFrom(
        this.http.get<any>(`${environment.apiUrl}/crawler/collections/${collectionId}?page=${page}&limit=20`)
      );
      if (response?.success) {
        this.collectionTweets = response.tweets || [];
        const p = response.pagination;
        this.collectionTotalPages = p?.pages || 1;
        this.collectionTotalTweets = p?.total || 0;
      }
      // Scroll to tweet section top after page change
      if (page > 1) {
        setTimeout(() => {
          document.getElementById('tweets-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 100);
      }
    } catch {
      this.setError('Gagal memuat tweets');
    } finally {
      this.isLoadingTweets = false;
    }
  }

  async loadCollectionJobs() {
    if (!this.selectedCollection) return;
    try {
      const cid = encodeURIComponent(this.selectedCollection.collectionId);
      const response = await lastValueFrom(
        this.http.get<any>(`${environment.apiUrl}/crawler/jobs?limit=500&collectionId=${cid}`)
      );
      if (response?.success) {
        this.jobs = response.jobs.map((j: any) => ({
          ...j,
          // sinceDate/untilDate now come directly from dedicated DB columns via the API
          sinceDate: j.sinceDate || undefined,
          untilDate: j.untilDate || undefined,
        }));
        if (!this.liveJob) {
          const running = this.jobs.find(j => j.status === 'processing' || j.status === 'queued');
          if (running) {
            this.liveJob = running;
            this.addLog(`Job sedang berjalan: "${running.keyword}"`, 'info');
          }
        }
      }
    } catch {
      // Non-critical
    }
  }

  goBack() {
    this.currentView = 'collections';
    this.selectedCollection = null;
    this.showCrawlForm = false;
    this.liveJob = null;
    this.viewingJobId = null;
    this.loadCollections();
  }

  trackJob(job: CrawlJob) {
    this.liveJob = job;
    this.viewingJobId = job.jobId;
    this.addLog(`Memantau job: "${job.keyword}"`, 'info', job.jobId);
  }

  // ============ DATE CHUNK HELPERS ============

  private computeMonthlyChunks(): { since: string; until: string; label: string }[] {
    if (!this.sinceDate || !this.untilDate) return [];

    const start = new Date(this.sinceDate + 'T00:00:00');
    const end   = new Date(this.untilDate + 'T00:00:00');
    if (start > end) return [];

    // Tanggal lokal; toISOString() memakai UTC sehingga di Indonesia mundur sehari.
    const pad = (n: number) => String(n).padStart(2, '0');
    const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const chunks: { since: string; until: string; label: string }[] = [];

    let curYear  = start.getFullYear();
    let curMonth = start.getMonth();

    while (true) {
      const monthStart = new Date(curYear, curMonth, 1);
      if (monthStart > end) break;

      const monthEnd   = new Date(curYear, curMonth + 1, 0);
      const chunkSince = monthStart < start ? start    : monthStart;
      const chunkUntil = monthEnd   > end   ? end      : monthEnd;

      chunks.push({
        since: fmt(chunkSince),
        until: fmt(chunkUntil),
        label: monthStart.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })
      });

      curMonth++;
      if (curMonth > 11) { curYear++; curMonth = 0; }
    }

    return chunks;
  }

  get monthlyChunks(): { since: string; until: string; label: string }[] {
    return this.computeMonthlyChunks();
  }

  get isMultiMonth(): boolean {
    return this.monthlyChunks.length > 1;
  }

  // ============ CRAWL ============

  get crawlQuery(): string {
    if (this.crawlKeywords.length === 0) return '';
    // Join with OR — no auto-quoting so multi-word terms match broadly (all words must appear,
    // not necessarily adjacent). Users can add manual quotes for exact phrase matching.
    // Kurung perlu supaya filter dan tanggal berlaku untuk semua kata kunci, bukan hanya yang terakhir.
    let q = this.crawlKeywords.join(' OR ');
    if (this.crawlKeywords.length > 1) q = `(${q})`;
    if (this.filterRetweets) q += ' -filter:retweets';
    if (this.langId) q += ' lang:id';
    return q;
  }

  addCrawlKeyword() {
    const val = this.crawlKeywordInput.trim().replace(/,+$/, '').trim();
    if (!val || this.crawlKeywords.includes(val)) {
      this.crawlKeywordInput = '';
      return;
    }
    this.crawlKeywords.push(val);
    this.crawlKeywordInput = '';
  }

  removeCrawlKeyword(index: number) {
    this.crawlKeywords.splice(index, 1);
  }

  onKeywordInputKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      this.addCrawlKeyword();
    }
  }

  /**
   * Kirim semua rentang dalam satu permintaan. Saat koneksi putus dicoba lagi;
   * batchId yang sama membuat server tidak membuat job ganda.
   */
  private async postCrawl(body: object): Promise<any> {
    const batchId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    for (let attempt = 1; ; attempt++) {
      try {
        return await lastValueFrom(this.http.post<any>(`${environment.apiUrl}/crawler/start`, { ...body, batchId }));
      } catch (error: any) {
        if (![0, 502, 503, 504].includes(error?.status)) throw error;
        if (attempt === 6) {
          throw { error: { error: 'Koneksi ke server terputus. Muat ulang halaman dan cek daftar job sebelum mengirim lagi.' } };
        }
        this.addLog(`Koneksi terputus, mencoba lagi (${attempt}/5)`, 'info');
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    }
  }

  async submitCrawlJob() {
    const now = Date.now();
    if (this.isSubmitting || now < this.submitCooldownUntil) {
      if (now < this.submitCooldownUntil) {
        this.setError('Silakan tunggu beberapa detik sebelum mengirim crawl lain');
      }
      return;
    }

    if (this.crawlKeywords.length === 0) {
      this.setError('Minimal satu keyword harus ditambahkan');
      return;
    }
    if (!this.selectedCollection) {
      this.setError('Pilih collection terlebih dahulu');
      return;
    }

    const chunks = this.monthlyChunks;
    const isMulti = chunks.length > 1;
    const query = this.crawlQuery;

    if (isMulti) {
      const ok = await this.showConfirm(
        'Konfirmasi Multi-Job Crawl',
        `Rentang tanggal mencakup ${chunks.length} bulan.\n\nSistem akan membuat ${chunks.length} job crawl terpisah (masing-masing 1 bulan, target ${this.targetCount} tweet/bulan).\n\nTotal maksimal: ~${chunks.length * this.targetCount} tweet`
      );
      if (!ok) return;
    }

    try {
      this.isSubmitting = true;
      this.submitCooldownUntil = Date.now() + 3000;

      const response = await this.postCrawl({
        collectionId: this.selectedCollection!.collectionId,
        keyword: query,
        targetCount: this.targetCount,
        ranges: isMulti
          ? chunks.map(({ since, until }) => ({ sinceDate: since, untilDate: until }))
          : [{ sinceDate: this.sinceDate || null, untilDate: this.untilDate || null }],
      });
      if (!response?.success) {
        this.setError(response?.message || 'Gagal memulai crawling');
        return;
      }

      this.liveJob = {
        jobId: response.jobId,
        keyword: isMulti ? `${query} (${chunks[0].label})` : query,
        status: 'queued',
        targetCount: this.targetCount,
        collectedCount: 0,
        progress: 0,
        createdAt: new Date().toISOString()
      };
      this.viewingJobId = response.jobId;
      if (isMulti) {
        this.addLog(`${chunks.length} job dikirim: "${query}", ${chunks[0].label} sampai ${chunks[chunks.length - 1].label}`, 'info');
        this.setSuccess(`${chunks.length} job crawl berhasil dikirim (1 job per bulan)!`);
      } else {
        this.addLog(`Job dikirim: "${query}" (target: ${this.targetCount})`, 'info', response.jobId);
        this.setSuccess('Crawling dimulai! Pantau progress di panel monitor.');
      }

      this.showCrawlForm = false;
      this.crawlKeywords = [];
      this.crawlKeywordInput = '';
      this.targetCount = 100;
      this.sinceDate = '';
      this.untilDate = '';
      this.loadCollectionJobs();

    } catch (error: any) {
      this.setError(error?.error?.error || 'Gagal memulai crawling');
    } finally {
      this.isSubmitting = false;
    }
  }

  async cancelJob(jobId: string) {
    if (!await this.showConfirm('Batalkan Job', 'Batalkan job crawl ini?')) return;
    try {
      const response = await lastValueFrom(
        this.http.post<any>(`${environment.apiUrl}/crawler/cancel/${jobId}`, {})
      );
      if (response?.success) {
        if (this.liveJob?.jobId === jobId) {
          this.liveJob = { ...this.liveJob, status: 'cancelled' };
        }
        this.addLog('Job dibatalkan oleh pengguna', 'error');
        this.setSuccess('Job dibatalkan');
        this.loadCollectionJobs();
      }
    } catch {
      this.setError('Gagal membatalkan job');
    }
  }

  get hasActiveJobs(): boolean {
    return this.jobs.some(j => j.status === 'queued' || j.status === 'processing');
  }

  async stopAllJobs() {
    const activeCount = this.jobs.filter(j => j.status === 'queued' || j.status === 'processing').length;
    if (!await this.showConfirm(
      'Hentikan Semua Job',
      `Ini akan membatalkan ${activeCount} job yang antre atau sedang berjalan. Tweet yang sudah tersimpan tidak dihapus. Lanjutkan?`
    )) return;

    try {
      const response = await lastValueFrom(
        this.http.post<any>(`${environment.apiUrl}/crawler/stop-all`, {})
      );
      if (response?.success) {
        this.liveJob = null;
        this.addLog(`Semua job dihentikan (${response.cancelled} dibatalkan)`, 'error', 'system');
        this.setSuccess(`Queue dibersihkan — ${response.cancelled} job dibatalkan`);
        this.loadCollectionJobs();
      }
    } catch {
      this.setError('Gagal menghentikan semua job');
    }
  }

  async resumeJob(jobId: string) {
    if (!await this.showConfirm('Lanjutkan Job', 'Job akan diteruskan dari tweet terakhir yang tersimpan. Lanjutkan?')) return;
    try {
      const response = await lastValueFrom(
        this.http.post<any>(`${environment.apiUrl}/crawler/resume/${jobId}`, {})
      );
      if (response?.success) {
        const originalJob = this.jobs.find(j => j.jobId === jobId);
        this.liveJob = {
          jobId: response.jobId,
          keyword: originalJob?.keyword || '',
          status: 'queued',
          targetCount: originalJob?.targetCount || 100,
          collectedCount: response.collectedCount || 0,
          progress: originalJob?.progress || 0,
          createdAt: new Date().toISOString(),
          sinceDate: originalJob?.sinceDate,
          untilDate: originalJob?.untilDate,
        };
        this.addLog(`Job dilanjutkan: "${this.liveJob.keyword}"`, 'info');
        this.setSuccess('Job dilanjutkan dan menunggu giliran.');
        this.loadCollectionJobs();
      }
    } catch (error: any) {
      this.setError(error?.error?.error || 'Gagal melanjutkan job');
    }
  }

  // ============ HELPERS ============

  get isJobActive(): boolean {
    return !!this.liveJob && (this.liveJob.status === 'processing' || this.liveJob.status === 'queued');
  }

  get allTweetsSelected(): boolean {
    return this.collectionTweets.length > 0 &&
      this.collectionTweets.every(t => this.selectedTweetIds.has(t.id));
  }

  get hasSelectedTweets(): boolean {
    return this.selectedTweetIds.size > 0;
  }

  get selectedCount(): number {
    return this.selectedTweetIds.size;
  }

  get filteredJobs(): CrawlJob[] {
    if (!this.jobSearchQuery.trim()) return this.jobs;
    const q = this.jobSearchQuery.toLowerCase().trim();
    return this.jobs.filter(j =>
      j.keyword.toLowerCase().includes(q) ||
      j.jobId.toLowerCase().includes(q) ||
      j.status.toLowerCase().includes(q)
    );
  }

  get jobsTotalPages(): number {
    return Math.max(1, Math.ceil(this.filteredJobs.length / this.jobsPageSize));
  }

  get pagedJobs(): CrawlJob[] {
    const start = (this.jobsPage - 1) * this.jobsPageSize;
    return this.sortedJobs.slice(start, start + this.jobsPageSize);
  }

  private get sortedJobs(): CrawlJob[] {
    if (!this.jobSort) return this.filteredJobs;
    const { key, direction } = this.jobSort;
    return [...this.filteredJobs].sort((a, b) => {
      const [x, y] = [a[key] ?? '', b[key] ?? ''];
      return x === y ? 0 : (x < y ? -direction : direction);
    });
  }

  /** Klik pertama: terbaru/terbanyak dulu. Klik berikutnya membalik arahnya. */
  sortJobs(key: JobSortKey) {
    const direction = this.jobSort?.key === key && this.jobSort.direction === -1 ? 1 : -1;
    this.jobSort = { key, direction };
    this.jobsPage = 1;
  }

  ariaSort(key: JobSortKey): 'ascending' | 'descending' | null {
    if (this.jobSort?.key !== key) return null;
    return this.jobSort.direction === 1 ? 'ascending' : 'descending';
  }

  sortIcon(key: JobSortKey): string {
    return { ascending: 'fa-sort-up', descending: 'fa-sort-down', none: 'fa-sort' }[this.ariaSort(key) ?? 'none'];
  }

  onJobSearchChange() {
    this.jobsPage = 1;
  }

  shortJobId(jobId: string): string {
    return jobId.slice(0, 8).toUpperCase();
  }

  jobDuration(job: CrawlJob): string {
    const end = job.completedAt ? new Date(job.completedAt) : (job.status === 'processing' ? new Date() : null);
    if (!end) return '';
    const start = new Date(job.createdAt);
    const sec = Math.round((end.getTime() - start.getTime()) / 1000);
    if (sec < 60) return `${sec}d`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m ${sec % 60}d`;
    return `${Math.floor(sec / 3600)}j ${Math.floor((sec % 3600) / 60)}m`;
  }

  toggleSelectTweet(id: number) {
    if (this.selectedTweetIds.has(id)) {
      this.selectedTweetIds.delete(id);
    } else {
      this.selectedTweetIds.add(id);
    }
  }

  toggleSelectAllTweets() {
    if (this.allTweetsSelected) {
      this.selectedTweetIds.clear();
    } else {
      this.collectionTweets.forEach(t => this.selectedTweetIds.add(t.id));
    }
  }

  async bulkDeleteTweets() {
    if (!this.selectedCollection || this.selectedTweetIds.size === 0) return;
    const count = this.selectedTweetIds.size;
    if (!await this.showConfirm('Hapus Tweet', `Hapus ${count} tweet yang dipilih dari database?`)) return;
    try {
      const ids = Array.from(this.selectedTweetIds);
      await lastValueFrom(
        this.http.delete<any>(
          `${environment.apiUrl}/crawler/collections/${this.selectedCollection.collectionId}/tweets/bulk`,
          { body: { tweetIds: ids } }
        )
      );
      this.selectedTweetIds.clear();
      this.setSuccess(`${count} tweet berhasil dihapus`);
      await this.loadCollectionTweets(this.selectedCollection.collectionId, this.collectionPage);
    } catch (e: any) {
      this.setError(e?.error?.error || 'Gagal menghapus tweets');
    }
  }

  goToJumpPage() {
    if (!this.selectedCollection) return;
    const page = Math.max(1, Math.min(this.collectionTotalPages, Math.floor(this.jumpPageInput) || 1));
    this.loadCollectionTweets(this.selectedCollection.collectionId, page);
  }

  async exportToExcel(collection: CrawlerCollection) {
    if (!collection.tweetCount || collection.tweetCount === 0) {
      this.setError('Tidak ada tweet untuk diekspor');
      return;
    }
    this.isExportingExcel = true;
    try {
      const response = await lastValueFrom(
        this.http.get(
          `${environment.apiUrl}/crawler/collections/${collection.collectionId}/export/excel`,
          { responseType: 'blob' }
        )
      );
      const url = window.URL.createObjectURL(response as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${collection.name.replace(/[^a-z0-9_\-]/gi, '_')}_${Date.now()}.xlsx`;
      a.click();
      window.URL.revokeObjectURL(url);
      this.setSuccess(`Export berhasil: ${collection.tweetCount} tweets → Excel`);
    } catch (error: any) {
      this.setError(error?.error?.error || 'Gagal mengekspor ke Excel');
    } finally {
      this.isExportingExcel = false;
    }
  }

  async sendToAnalysis(collection: CrawlerCollection) {
    if (!collection.tweetCount || collection.tweetCount === 0) {
      this.setError('Collection belum memiliki tweet untuk dianalisis');
      return;
    }
    if (!await this.showConfirm('Kirim ke Analisis', `Kirim ${collection.tweetCount} tweet dari "${collection.name}" ke halaman analisis sentimen?`)) return;

    try {
      this.isSendingToAnalysis = true;
      const response = await lastValueFrom(
        this.http.post<any>(
          `${environment.apiUrl}/crawler/collections/${collection.collectionId}/send-to-analysis`,
          {}
        )
      );
      if (response?.success) {
        this.setSuccess(`${response.totalItems} tweet berhasil dipindahkan! Mengarahkan ke halaman analisis...`);
        setTimeout(() => {
          this.router.navigate(['/analysis'], { queryParams: { sessionId: response.sessionId } });
        }, 1500);
      }
    } catch (error: any) {
      this.setError(error?.error?.error || 'Gagal mengirim data ke analisis');
    } finally {
      this.isSendingToAnalysis = false;
    }
  }

  private setSuccess(msg: string) {
    this.successMessage = msg;
    setTimeout(() => (this.successMessage = ''), 5000);
  }

  private setError(msg: string) {
    this.errorMessage = msg;
    setTimeout(() => (this.errorMessage = ''), 6000);
  }

  formatDate(dateStr: string): string {
    if (!dateStr) return '-';
    return new Date(dateStr).toLocaleDateString('id-ID', {
      year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit'
    });
  }

  formatDateShort(dateStr: string | null | undefined): string {
    if (!dateStr) return '?';
    return new Date(dateStr).toLocaleDateString('id-ID', {
      year: 'numeric', month: 'short', day: 'numeric'
    });
  }

  // Returns e.g. "Jan 2020", "Jan 2020 – Des 2020", or null (no filter)
  formatDateRange(since: string | null | undefined, until: string | null | undefined): string | null {
    if (!since && !until) return null;
    const fmt = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('id-ID', {
      month: 'short', year: 'numeric'
    });
    if (since && until) {
      const s = fmt(since);
      const u = fmt(until);
      return s === u ? s : `${s} – ${u}`;
    }
    if (since) return `Sejak ${fmt(since)}`;
    return `Sampai ${fmt(until!)}`;
  }
}

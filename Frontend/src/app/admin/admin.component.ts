import { DatePipe } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Observable, firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { StatusLabelPipe } from '../shared/status-label.pipe';
import { describeAction } from './audit-actions';

type Tab = 'users' | 'crawler' | 'activity';

interface Stats { users: number; demoAccounts: number; analyses: number; tweets: number; activeJobs: number; }

interface AdminUser {
  id: number;
  username: string;
  email: string;
  role: 'user' | 'admin';
  is_active: boolean;
  is_self: boolean;
  created_at: string;
  last_login: string | null;
  analyses: number;
  sessions: number;
}

interface AdminJob {
  job_id: string;
  username: string;
  keyword: string;
  status: string;
  status_message: string | null;
  since_date: string | null;
  until_date: string | null;
  collected_count: number;
  target_count: number;
}

interface AuditLog {
  id: number;
  action: string;
  username: string | null;
  ip_address: string | null;
  device: string;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

interface SuspiciousLogin { username: string; ip_address: string; attempts: number; last_attempt: string; }

interface Page { page: number; totalPages: number; total: number; }

const FIRST_PAGE: Page = { page: 1, totalPages: 1, total: 0 };
const JOB_REFRESH_MS = 5000;

@Component({
  selector: 'app-admin',
  standalone: true,
  imports: [DatePipe, FormsModule, RouterLink, StatusLabelPipe],
  templateUrl: './admin.component.html',
  styleUrls: ['./admin.component.css']
})
export class AdminComponent implements OnInit, OnDestroy {
  private http = inject(HttpClient);
  private api = `${environment.apiUrl}/admin`;
  private jobTimer?: ReturnType<typeof setInterval>;
  private searchTimer?: ReturnType<typeof setTimeout>;

  readonly describeAction = describeAction;
  readonly tabs: { id: Tab; label: string }[] = [
    { id: 'users', label: 'Pengguna' },
    { id: 'crawler', label: 'Crawler' },
    { id: 'activity', label: 'Aktivitas' }
  ];

  tab: Tab = 'users';
  stats?: Stats;
  busy = false;
  error = '';
  success = '';

  users: AdminUser[] = [];
  userPage = FIRST_PAGE;
  userFilter = { search: '', role: '', account: 'real' };
  newUser: { username: string; email: string; role: string } | null = null;
  /** Kata sandi sementara; hanya ada di sini sampai admin menutupnya. */
  issued: { username: string; password: string } | null = null;
  copied = false;

  jobs: AdminJob[] = [];
  jobPage = FIRST_PAGE;
  jobStatus = '';

  logs: AuditLog[] = [];
  logPage = FIRST_PAGE;
  logFilter = { search: '', group: '' };
  suspicious: SuspiciousLogin[] = [];

  ngOnInit() {
    this.refresh();
    this.jobTimer = setInterval(() => {
      if (this.tab === 'crawler' && !this.busy) this.refresh();
    }, JOB_REFRESH_MS);
  }

  ngOnDestroy() {
    clearInterval(this.jobTimer);
    clearTimeout(this.searchTimer);
  }

  openTab(tab: Tab) {
    this.tab = tab;
    this.error = this.success = '';
    this.refresh();
  }

  /** Muat ulang ringkasan dan isi tab yang sedang dibuka. */
  async refresh() {
    const load = { users: this.loadUsers, crawler: this.loadJobs, activity: this.loadLogs }[this.tab];
    try {
      const [{ stats }] = await Promise.all([this.get<{ stats: Stats }>('stats'), load.call(this)]);
      this.stats = stats;
    } catch (error) {
      this.showError(error);
    }
  }

  async goTo(page: number) {
    try {
      if (this.tab === 'users') await this.loadUsers(page);
      else if (this.tab === 'crawler') await this.loadJobs(page);
      else await this.loadLogs(page);
    } catch (error) {
      this.showError(error);
    }
  }

  searchSoon() {
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.goTo(1), 300);
  }

  get currentPage(): Page {
    return { users: this.userPage, crawler: this.jobPage, activity: this.logPage }[this.tab];
  }

  // ── Pengguna ──────────────────────────────────────────────────────────────

  createUser() {
    const form = this.newUser;
    if (!form) return;
    this.run(async () => {
      this.issue(await this.send<{ username: string; password: string }>('post', 'users', form));
      this.newUser = null;
      return `Akun ${form.username} dibuat.`;
    });
  }

  setActive(user: AdminUser, isActive: boolean) {
    if (!isActive && !confirm(`Nonaktifkan ${user.username}? Pengguna ini langsung keluar dan job crawl-nya dihentikan.`)) return;
    this.run(async () => {
      await this.send('put', `users/${user.id}/status`, { isActive });
      return `${user.username} ${isActive ? 'diaktifkan' : 'dinonaktifkan'}.`;
    });
  }

  setRole(user: AdminUser, select: HTMLSelectElement) {
    const role = select.value;
    if (role === 'admin' && !confirm(`Jadikan ${user.username} admin? Pengguna ini akan mendapat semua hak di halaman ini.`)) {
      select.value = user.role;
      return;
    }
    this.run(async () => {
      try {
        await this.send('put', `users/${user.id}/role`, { role });
      } catch (error) {
        select.value = user.role;
        throw error;
      }
      return `Peran ${user.username} diubah.`;
    });
  }

  resetPassword(user: AdminUser) {
    if (!confirm(`Atur ulang kata sandi ${user.username}? Kata sandi lama tidak berlaku lagi dan semua sesinya diakhiri.`)) return;
    this.run(async () => {
      this.issue(await this.send<{ username: string; password: string }>('post', `users/${user.id}/reset-password`));
      return '';
    });
  }

  endSessions(user: AdminUser) {
    if (!confirm(`Keluarkan ${user.username} dari semua perangkat?`)) return;
    this.run(async () => {
      const { ended } = await this.send<{ ended: number }>('delete', `users/${user.id}/sessions`);
      return `${ended} sesi ${user.username} diakhiri.`;
    });
  }

  deleteUser(user: AdminUser) {
    if (!confirm(`Hapus ${user.username} beserta semua data dan analisisnya? Tindakan ini tidak bisa dibatalkan.`)) return;
    this.run(async () => {
      await this.send('delete', `users/${user.id}`);
      return `${user.username} dihapus.`;
    });
  }

  deleteDemoAccounts() {
    if (!confirm('Hapus semua akun demo? Pengunjung yang sedang mencoba demo akan langsung keluar.')) return;
    this.run(async () => {
      const { deleted } = await this.send<{ deleted: number }>('delete', 'demo-accounts');
      return `${deleted} akun demo dihapus.`;
    });
  }

  async copyPassword() {
    if (!this.issued) return;
    try {
      await navigator.clipboard.writeText(this.issued.password);
      this.copied = true;
    } catch {
      this.error = 'Tidak bisa menyalin otomatis. Pilih teksnya lalu salin manual.';
    }
  }

  // ── Crawler ───────────────────────────────────────────────────────────────

  isRunning = (job: AdminJob) => job.status === 'queued' || job.status === 'processing';

  cancelJob(job: AdminJob) {
    if (!confirm(`Batalkan pengambilan "${job.keyword}" milik ${job.username}?`)) return;
    this.run(async () => {
      await this.send('post', `crawler-jobs/${job.job_id}/cancel`);
      return 'Job dibatalkan.';
    });
  }

  stopAllJobs() {
    if (!confirm('Hentikan semua job crawl milik semua pengguna? Tweet yang sudah terkumpul tetap tersimpan.')) return;
    this.run(async () => {
      const { cancelled } = await this.send<{ cancelled: number }>('post', 'crawler-jobs/stop-all');
      return `${cancelled} job dihentikan.`;
    });
  }

  // ── Pemuatan data ─────────────────────────────────────────────────────────

  private async loadUsers(page = this.userPage.page): Promise<void> {
    const data = await this.get<Page & { users: AdminUser[] }>('users', { ...this.userFilter, page });
    // Halaman terakhir bisa hilang setelah penghapusan.
    if (page > data.totalPages) return this.loadUsers(data.totalPages);
    this.users = data.users;
    this.userPage = data;
  }

  private async loadJobs(page = this.jobPage.page): Promise<void> {
    const data = await this.get<Page & { jobs: AdminJob[] }>('crawler-jobs', { status: this.jobStatus, page });
    if (page > data.totalPages) return this.loadJobs(data.totalPages);
    this.jobs = data.jobs;
    this.jobPage = data;
  }

  private async loadLogs(page = this.logPage.page) {
    const [data, { logins }] = await Promise.all([
      this.get<Page & { logs: AuditLog[] }>('audit-logs', { ...this.logFilter, page }),
      this.get<{ logins: SuspiciousLogin[] }>('suspicious-logins')
    ]);
    this.logs = data.logs;
    this.logPage = data;
    this.suspicious = logins;
  }

  private issue({ username, password }: { username: string; password: string }) {
    this.issued = { username, password };
    this.copied = false;
  }

  /** Jalankan satu tindakan, tampilkan hasilnya, lalu muat ulang tab. */
  private async run(action: () => Promise<string>) {
    if (this.busy) return;
    this.busy = true;
    this.error = this.success = '';
    try {
      this.success = await action();
      await this.refresh();
    } catch (error) {
      this.showError(error);
    } finally {
      this.busy = false;
    }
  }

  private showError(error: unknown) {
    this.error = (error instanceof HttpErrorResponse && error.error?.error) || 'Server tidak bisa dihubungi. Coba lagi.';
  }

  private get<T>(path: string, params: Record<string, string | number> = {}): Promise<T> {
    return firstValueFrom(this.http.get<T>(`${this.api}/${path}`, { params }));
  }

  private send<T>(method: 'post' | 'put' | 'delete', path: string, body: object = {}): Promise<T> {
    const request: Observable<T> = this.http.request<T>(method, `${this.api}/${path}`, { body });
    return firstValueFrom(request);
  }
}

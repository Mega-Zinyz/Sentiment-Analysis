import { Component, OnDestroy, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { Subscription, firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { AuthService } from '../services/auth.service';
import { DEMO_PARTS } from './demo-steps';

const HIGHLIGHT_CLASS = 'guide-highlight';
const POLL_MS = 250;

const isShown = (el: HTMLElement | null): el is HTMLElement => !!el?.offsetHeight;
const find = (selector: string) => document.querySelector<HTMLElement>(selector);

/** Panduan langkah demi langkah untuk akun demo. Isinya ada di demo-steps.ts. */
@Component({
  selector: 'app-demo-guide',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './demo-guide.component.html',
  styleUrls: ['./demo-guide.component.css']
})
export class DemoGuideComponent implements OnInit, OnDestroy {
  private http = inject(HttpClient);
  private router = inject(Router);
  private authService = inject(AuthService);

  readonly parts = DEMO_PARTS;
  visible = false;
  open = true;
  part = 0;
  index = 0;
  /** Menunggu proses yang dipicu tombol "Lakukan". */
  waiting = false;
  error = '';

  private email = '';
  private analysisId: string | null = null;
  private timer?: ReturnType<typeof setInterval>;
  private subscription?: Subscription;

  get steps() { return this.parts[this.part].steps; }
  get step() { return this.steps[this.index]; }
  get isLast() { return this.part === this.parts.length - 1 && this.index === this.steps.length - 1; }

  /** Langkah tanpa `path` bergantung pada keadaan halaman, jadi tidak bisa dimundurkan. */
  get canGoBack() { return this.index > 0 && !!this.step.path; }

  ngOnInit() {
    this.subscription = this.authService.currentUser.subscribe((user) => {
      const email = user?.email ?? '';
      this.visible = email.endsWith('@demo.invalid');
      if (email === this.email) return;
      this.email = email;
      this.analysisId = null;
      this.restore();
      if (this.visible && this.open && this.part === 0 && this.index === 0) this.follow();
    });
  }

  ngOnDestroy() {
    this.subscription?.unsubscribe();
    this.stopFollowing();
  }

  next() {
    if (this.step.click) {
      const button = find(this.step.click) as HTMLButtonElement | null;
      // Pengunjung sudah pindah halaman: ulangi bagian ini dari awal.
      if (!isShown(button)) return this.goTo(this.part, 0);
      this.waiting = true;
      button.click();
      return;
    }
    return this.advance();
  }

  private advance() {
    return this.index < this.steps.length - 1
      ? this.goTo(this.part, this.index + 1)
      : this.goTo(this.part + 1, 0);
  }

  async goTo(part: number, index: number) {
    this.part = part;
    this.index = index;
    this.open = true;
    this.waiting = false;
    this.error = '';
    this.save();
    this.stopFollowing();

    const step = this.step;
    try {
      if (step.path) await this.navigate(step.path, step.query);
      if (this.step === step && this.open) this.follow();
    } catch {
      this.error = 'Analisis contoh tidak ditemukan. Keluar, lalu buka demo lagi untuk memulai dari awal.';
    }
  }

  reopen() {
    // Langkah di tengah proses tidak bisa disambung setelah halaman berpindah.
    this.goTo(this.part, this.step.path || isShown(find(this.step.target)) ? this.index : 0);
  }

  close() {
    this.open = false;
    this.stopFollowing();
    this.save();
  }

  finish() {
    this.part = 0;
    this.index = 0;
    this.close();
  }

  private async navigate(path: string, query: Record<string, string> = {}) {
    const needsId = path.includes(':id') || Object.values(query).includes(':id');
    const id = needsId ? await this.loadAnalysisId() : '';
    const queryParams = Object.fromEntries(
      Object.entries(query).map(([key, value]) => [key, value === ':id' ? id : value])
    );
    await this.router.navigate([path.replace(':id', id)], { queryParams });
  }

  /** Analisis contoh adalah yang pertama dibuat di akun demo. */
  private async loadAnalysisId(): Promise<string> {
    if (!this.analysisId) {
      const { analyses } = await firstValueFrom(
        this.http.get<{ analyses: { id: number }[] }>(`${environment.apiUrl}/analysis-history?limit=50`, {
          headers: { Authorization: `Bearer ${this.authService.getToken()}` }
        })
      );
      if (!analyses?.length) throw new Error('kosong');
      this.analysisId = String(Math.min(...analyses.map(({ id }) => id)));
    }
    return this.analysisId;
  }

  /**
   * Ikuti halaman selama langkah ini berlangsung: sorot bagian yang dituju begitu
   * muncul, dan maju sendiri setelah pengunjung menyelesaikan tugasnya.
   */
  private follow() {
    let scrolled = false;
    this.timer = setInterval(() => {
      const { target, done } = this.step;
      if (done && isShown(find(done))) {
        this.advance();
        return;
      }
      const el = find(target);
      if (!isShown(el) || el.classList.contains(HIGHLIGHT_CLASS)) return;
      this.clearHighlight();
      el.classList.add(HIGHLIGHT_CLASS);
      if (!scrolled) el.scrollIntoView({ behavior: 'smooth', block: el.offsetHeight > innerHeight / 2 ? 'start' : 'center' });
      scrolled = true;
    }, POLL_MS);
  }

  private stopFollowing() {
    clearInterval(this.timer);
    this.clearHighlight();
  }

  private clearHighlight() {
    document.querySelectorAll(`.${HIGHLIGHT_CLASS}`).forEach((el) => el.classList.remove(HIGHLIGHT_CLASS));
  }

  private save() {
    const { email, part, index, open } = this;
    sessionStorage.setItem('demoGuide', JSON.stringify({ email, part, index, open }));
  }

  private restore() {
    const saved = JSON.parse(sessionStorage.getItem('demoGuide') || '{}');
    const step = saved.email === this.email ? this.parts[saved.part]?.steps[saved.index] : undefined;
    this.part = step ? saved.part : 0;
    this.index = step?.path ? saved.index : 0;
    this.open = step ? saved.open !== false : true;
  }
}

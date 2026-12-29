import { Component, EventEmitter, Input, OnChanges, Output, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { environment } from '../../../environments/environment';

interface CleaningPlan {
  total: number;
  remaining: number;
  duplicates: number;
  empty: number;
  changed: number;
  locked: boolean;
  applied?: boolean;
  examples?: { before: string; after: string }[];
}

@Component({
  selector: 'app-data-cleaning',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './data-cleaning.component.html',
  styleUrls: ['./data-cleaning.component.css']
})
export class DataCleaningComponent implements OnChanges {
  private http = inject(HttpClient);

  @Input({ required: true }) sessionId!: string;
  /** Jumlah data yang tersisa setelah pembersihan disimpan. */
  @Output() cleaned = new EventEmitter<number>();

  removeDuplicates = true;
  anonymize = true;
  plan: CleaningPlan | null = null;
  result: CleaningPlan | null = null;
  loading = false;
  error = '';

  get hasChanges(): boolean {
    return !!this.plan && this.plan.duplicates + this.plan.empty + this.plan.changed > 0;
  }

  ngOnChanges() {
    this.result = null;
    this.preview();
  }

  preview() {
    this.send(false, (plan) => { this.plan = plan; });
  }

  apply() {
    this.send(true, (result) => {
      this.result = result;
      this.cleaned.emit(result.remaining);
    });
  }

  private send(apply: boolean, done: (plan: CleaningPlan) => void) {
    const sessionId = this.sessionId;
    this.loading = true;
    this.error = '';
    const headers = new HttpHeaders({ Authorization: `Bearer ${localStorage.getItem('token')}` });
    const body = { removeDuplicates: this.removeDuplicates, anonymize: this.anonymize, apply };
    this.http.post<CleaningPlan>(`${environment.apiUrl}/raw-data/clean/${encodeURIComponent(sessionId)}`, body, { headers })
      .subscribe({
        next: (plan) => {
          if (sessionId !== this.sessionId) return;
          this.loading = false;
          done(plan);
        },
        error: (err) => {
          if (sessionId !== this.sessionId) return;
          this.loading = false;
          this.error = err.error?.error || 'Pembersihan data gagal. Coba lagi.';
        }
      });
  }
}

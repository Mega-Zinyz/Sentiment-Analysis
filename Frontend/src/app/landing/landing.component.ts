import { Component, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterModule } from '@angular/router';
import { AuthService } from '../services/auth.service';
import { SITE_INFO } from './site-info';

@Component({
  selector: 'app-landing',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './landing.component.html',
  styleUrls: ['./landing.component.css']
})
export class LandingComponent {
  private authService = inject(AuthService);
  private router = inject(Router);

  readonly info = SITE_INFO;
  loading = false;
  error = '';

  // Hasil nyata dari Backend/data/demo_seed.json, disalin agar halaman ini
  // tetap tampil lengkap walaupun backend sedang mati.
  readonly total = 2392;
  readonly distribution = [
    { key: 'pos', label: 'Positif', count: 1284 },
    { key: 'neg', label: 'Negatif', count: 991 },
    { key: 'neu', label: 'Netral', count: 117 }
  ];
  readonly samples = [
    { text: 'Kompetisi Karya Tulis Ilmiah Mahasiswa “Membangun Visi Indonesia Emas 2045”', key: 'pos', label: 'Positif', confidence: 55 },
    { text: 'Coba bahas potensi besar demografi bangsa menuju Indonesia emas 2045.', key: 'pos', label: 'Positif', confidence: 75 },
    { text: 'Ini progres menuju Indonesia Emas 2045 atau gimana? regresi?', key: 'neg', label: 'Negatif', confidence: 50 },
    { text: 'indonesia emas 2045 indonesia kena penyakit gula 2045', key: 'neg', label: 'Negatif', confidence: 73 }
  ];

  startDemo() {
    this.loading = true;
    this.error = '';
    this.authService.startDemo().subscribe({
      next: () => this.router.navigate(['/analysis-history']),
      error: (err) => {
        this.loading = false;
        this.error = err.error?.error || 'Demo belum bisa dibuka. Coba lagi beberapa saat lagi.';
      }
    });
  }
}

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
    { key: 'pos', label: 'Positif', count: 1135 },
    { key: 'neg', label: 'Negatif', count: 830 },
    { key: 'neu', label: 'Netral', count: 427 }
  ];
  readonly samples = [
    { text: 'Makan Bergizi Gratis, Investasi Jangka Panjang untuk SDM Unggul Menyambut Indonesia Emas 2045.', key: 'pos', label: 'Positif', confidence: 72 },
    { text: 'Pandemi Covid-19 Berisiko Gagalkan Target Generasi Emas Indonesia 2045?', key: 'neg', label: 'Negatif', confidence: 81 },
    { text: 'Ini progres menuju Indonesia Emas 2045 atau gimana? regresi?', key: 'neg', label: 'Negatif', confidence: 43 },
    { text: 'Cara Mengoptimalkan Bonus Demografi Menuju Indonesia Emas 2045', key: 'neu', label: 'Netral', confidence: 62 }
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

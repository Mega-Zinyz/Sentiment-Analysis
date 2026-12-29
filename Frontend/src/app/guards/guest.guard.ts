import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../services/auth.service';

/** Halaman depan hanya untuk tamu; pengguna yang sudah masuk langsung ke aplikasi. */
export const guestGuard = () => {
  const authService = inject(AuthService);
  const signedIn = !!authService.currentUserValue && !authService.isTokenExpired();
  return signedIn ? inject(Router).createUrlTree(['/analysis']) : true;
};

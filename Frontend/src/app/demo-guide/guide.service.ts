import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

/** Menghubungkan menu akun dengan panduan. */
@Injectable({ providedIn: 'root' })
export class GuideService {
  readonly opened = new Subject<void>();
}

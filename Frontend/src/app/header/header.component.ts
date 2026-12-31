import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule, Router } from '@angular/router';
import { AuthService, User } from '../services/auth.service';
import { GuideService } from '../demo-guide/guide.service';

@Component({
  selector: 'app-header',
  standalone: true,
  imports: [CommonModule, RouterModule],
  templateUrl: './header.component.html',
  styleUrls: ['./header.component.css']
})
export class HeaderComponent implements OnInit {
  currentUser: User | null = null;
  isMenuOpen = false;

  constructor(
    private authService: AuthService,
    private guideService: GuideService,
    private router: Router
  ) {}

  ngOnInit() {
    this.authService.currentUser.subscribe(user => {
      this.currentUser = user;
    });
  }

  get isAuthenticated(): boolean {
    return this.authService.isAuthenticated;
  }

  get isAdmin(): boolean {
    return this.authService.isAdmin;
  }

  get isDemo(): boolean {
    return !!this.currentUser?.email?.endsWith('@demo.invalid');
  }

  toggleMenu() {
    this.isMenuOpen = !this.isMenuOpen;
  }

  openGuide() {
    this.isMenuOpen = false;
    this.guideService.opened.next();
  }

  logout() {
    this.isMenuOpen = false;
    this.authService.logout().subscribe({
      next: () => {
        console.log('Logout successful');
        this.router.navigate(['/login']);
      },
      error: (error) => {
        console.error('Logout error:', error);
        // Still navigate to login even if logout failed
        this.router.navigate(['/login']);
      }
    });
  }
}

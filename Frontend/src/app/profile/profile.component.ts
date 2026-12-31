import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { AuthService } from '../services/auth.service';
import { environment } from '../../environments/environment';

interface UserProfile {
  id: number;
  username: string;
  email: string;
  role: string;
  created_at: string;
  updated_at: string;
}

interface ApiCredentials {
  xUsername?: string;
  xPassword?: string;
}

interface CredentialsInfo {
  configured: boolean;
  credentials: ApiCredentials | null;
  expiresAt: string | null;
  isActive: boolean;
  isExpired: boolean;
  lastUpdated: string;
}

interface UserSession {
  id: string;
  created_at: string;
  expires_at: string;
  status: 'active' | 'expired';
  device: string;
  current: boolean;
}

interface ProfileData {
  user: UserProfile;
  credentials: {
    hasCredentials: boolean;
    expiresAt: string | null;
    isActive: boolean;
    lastUpdated: string | null;
    isExpired: boolean;
  };
  statistics: {
    totalAnalyses: number;
    totalWordLibraries: number;
  };
}

@Component({
  selector: 'app-profile',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './profile.component.html',
  styleUrls: ['./profile.component.css']
})
export class ProfileComponent implements OnInit {
  private apiUrl = environment.apiUrl;
  
  profileData: ProfileData | null = null;
  credentialsInfo: CredentialsInfo | null = null;
  
  loading = false;
  error = '';
  success = '';
  
  // Profile update form
  profileForm = {
    username: '',
    email: ''
  };
  
  // Password change form
  passwordForm = {
    currentPassword: '',
    newPassword: '',
    confirmPassword: ''
  };
  
  // Cookie import
  cookieJson = '';
  cookieStatus: { hasCookies: boolean; count: number; updatedAt?: string } | null = null;

  // Session management
  userSessions: UserSession[] = [];
  sessionsLoading = false;

  activeTab = 'profile'; // profile, password, crawler-access, sessions

  constructor(
    private http: HttpClient,
    private route: ActivatedRoute,
    private authService: AuthService
  ) {}

  ngOnInit() {
    this.activeTab = this.route.snapshot.queryParamMap.get('tab') || this.activeTab;
    this.loadProfile();
    this.loadApiCredentials();
    this.loadCookieStatus();
    this.loadUserSessions();
  }

  async loadProfile() {
    try {
      const headers = this.authService.getAuthHeaders();
      this.profileData = await this.http.get<ProfileData>(`${this.apiUrl}/profile`, { headers }).toPromise() || null;
      
      if (this.profileData) {
        this.profileForm.username = this.profileData.user.username;
        this.profileForm.email = this.profileData.user.email;
      }
    } catch (error) {
      console.error('Error loading profile:', error);
      this.error = 'Failed to load profile';
    }
  }

  async loadApiCredentials() {
    try {
      const headers = this.authService.getAuthHeaders();
      this.credentialsInfo = await this.http.get<CredentialsInfo>(`${this.apiUrl}/profile/api-credentials`, { headers }).toPromise() || null;
    } catch (error) {
      console.error('Error loading crawler access settings:', error);
    }
  }

  async updateProfile() {
    if (!this.validateProfileForm()) return;
    
    this.loading = true;
    this.error = '';
    this.success = '';
    
    try {
      const headers = this.authService.getAuthHeaders();
      await this.http.put(`${this.apiUrl}/profile`, this.profileForm, { headers }).toPromise();
      
      this.success = 'Profile updated successfully!';
      setTimeout(() => this.success = '', 3000);
      
      // Reload profile data
      await this.loadProfile();
    } catch (error: any) {
      console.error('Error updating profile:', error);
      this.error = error.error?.error || 'Failed to update profile';
      setTimeout(() => this.error = '', 5000);
    } finally {
      this.loading = false;
    }
  }

  async changePassword() {
    if (!this.validatePasswordForm()) return;
    
    this.loading = true;
    this.error = '';
    this.success = '';
    
    try {
      const headers = this.authService.getAuthHeaders();
      await this.http.put(`${this.apiUrl}/profile/password`, this.passwordForm, { headers }).toPromise();
      
      this.success = 'Password changed successfully!';
      setTimeout(() => this.success = '', 3000);
      
      // Clear password form
      this.passwordForm = {
        currentPassword: '',
        newPassword: '',
        confirmPassword: ''
      };
    } catch (error: any) {
      console.error('Error changing password:', error);
      this.error = error.error?.error || 'Failed to change password';
      setTimeout(() => this.error = '', 5000);
    } finally {
      this.loading = false;
    }
  }

  validateProfileForm(): boolean {
    if (!this.profileForm.username || !this.profileForm.email) {
      this.error = 'Username and email are required';
      setTimeout(() => this.error = '', 5000);
      return false;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(this.profileForm.email)) {
      this.error = 'Please enter a valid email address';
      setTimeout(() => this.error = '', 5000);
      return false;
    }

    return true;
  }

  validatePasswordForm(): boolean {
    if (!this.passwordForm.currentPassword) {
      this.error = 'Current password is required';
      setTimeout(() => this.error = '', 5000);
      return false;
    }

    if (!this.passwordForm.newPassword) {
      this.error = 'New password is required';
      setTimeout(() => this.error = '', 5000);
      return false;
    }

    if (this.passwordForm.newPassword.length < 6) {
      this.error = 'New password must be at least 6 characters long';
      setTimeout(() => this.error = '', 5000);
      return false;
    }

    if (this.passwordForm.newPassword !== this.passwordForm.confirmPassword) {
      this.error = 'New passwords do not match';
      setTimeout(() => this.error = '', 5000);
      return false;
    }

    return true;
  }

  async loadCookieStatus() {
    try {
      const headers = this.authService.getAuthHeaders();
      this.cookieStatus = await this.http.get<any>(`${this.apiUrl}/profile/cookies/status`, { headers }).toPromise();
    } catch { this.cookieStatus = { hasCookies: false, count: 0 }; }
  }

  async saveCookies() {
    const raw = this.cookieJson.trim();
    if (!raw) return;
    let cookies: any[];
    try {
      cookies = JSON.parse(raw);
      if (!Array.isArray(cookies)) throw new Error('Bukan array');
    } catch {
      this.error = 'Format cookies tidak valid — harus berupa JSON array';
      setTimeout(() => this.error = '', 5000);
      return;
    }
    this.loading = true;
    try {
      const headers = this.authService.getAuthHeaders();
      await this.http.post(`${this.apiUrl}/profile/cookies`, { cookies }, { headers }).toPromise();
      this.success = `${cookies.length} cookies berhasil disimpan`;
      this.cookieJson = '';
      await this.loadCookieStatus();
      setTimeout(() => this.success = '', 5000);
    } catch (e: any) {
      this.error = e?.error?.error || 'Gagal menyimpan cookies';
      setTimeout(() => this.error = '', 5000);
    } finally { this.loading = false; }
  }

  async clearCookies() {
    if (!confirm('Hapus semua cookies tersimpan?')) return;
    try {
      const headers = this.authService.getAuthHeaders();
      await this.http.delete(`${this.apiUrl}/profile/cookies`, { headers }).toPromise();
      this.cookieStatus = { hasCookies: false, count: 0 };
      this.success = 'Cookies dihapus';
      setTimeout(() => this.success = '', 3000);
    } catch { /* ignore */ }
  }

  setActiveTab(tab: string) {
    this.activeTab = tab;
    this.error = '';
    this.success = '';
  }

  formatDate(dateString: string): string {
    return new Date(dateString).toLocaleDateString('id-ID', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  getCredentialStatus(): string {
    if (!this.credentialsInfo?.configured) return 'Belum diatur';
    if (this.credentialsInfo.isExpired) return 'Kedaluwarsa';
    if (!this.credentialsInfo.isActive) return 'Nonaktif';
    return 'Aktif';
  }

  getCredentialStatusColor(): string {
    if (!this.credentialsInfo?.configured) return '#586374';
    if (this.credentialsInfo.isExpired) return '#b3372b';
    if (!this.credentialsInfo.isActive) return '#94660c';
    return '#237a4b';
  }

  // Session Management Methods
  async loadUserSessions() {
    this.sessionsLoading = true;
    try {
      const headers = this.authService.getAuthHeaders();
      const response = await this.http.get<{success: boolean, sessions: UserSession[], total: number}>(`${this.apiUrl}/sessions`, { headers }).toPromise();
      
      if (response?.success) {
        this.userSessions = response.sessions || [];
      }
    } catch (error) {
      console.error('Error loading user sessions:', error);
      this.error = 'Gagal memuat sesi';
    }
    this.sessionsLoading = false;
  }

  async refreshSessions() {
    await this.loadUserSessions();
    this.success = 'Daftar sesi diperbarui';
    setTimeout(() => this.success = '', 3000);
  }

  async revokeSession(sessionId: string) {
    if (!confirm('Akhiri sesi ini? Perangkat tersebut harus login lagi.')) return;
    
    this.sessionsLoading = true;
    try {
      const headers = this.authService.getAuthHeaders();
      const response = await this.http.delete<{success: boolean, message: string}>(`${this.apiUrl}/sessions/${sessionId}`, { headers }).toPromise();
      
      if (response?.success) {
        this.success = 'Sesi diakhiri';
        await this.loadUserSessions();
      }
    } catch (error) {
      console.error('Error revoking session:', error);
      this.error = 'Gagal mengakhiri sesi';
    }
    this.sessionsLoading = false;
    setTimeout(() => this.success = '', 3000);
  }

  async revokeOtherSessions() {
    if (!confirm('Akhiri semua sesi lain? Anda tetap masuk di perangkat ini.')) return;
    
    this.sessionsLoading = true;
    try {
      const headers = this.authService.getAuthHeaders();
      const response = await this.http.delete<{success: boolean, message: string, revokedCount: number}>(`${this.apiUrl}/sessions`, { headers }).toPromise();
      
      if (response?.success) {
        this.success = `${response.revokedCount} sesi lain diakhiri`;
        await this.loadUserSessions();
      }
    } catch (error) {
      console.error('Error revoking other sessions:', error);
      this.error = 'Gagal mengakhiri sesi lain';
    }
    this.sessionsLoading = false;
    setTimeout(() => this.success = '', 3000);
  }
}

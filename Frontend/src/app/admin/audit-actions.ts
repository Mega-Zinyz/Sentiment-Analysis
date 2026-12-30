const LABELS: Record<string, string> = {
  AUTH_LOGIN_SUCCESS: 'Login', AUTH_LOGIN_FAILED: 'Gagal login', AUTH_REGISTER_SUCCESS: 'Mendaftar',
  AUTH_DEMO_LOGIN: 'Membuka demo',
  PASSWORD_CHANGE_SUCCESS: 'Mengganti kata sandi', PASSWORD_CHANGE_FAILED: 'Gagal mengganti kata sandi',
  PROFILE_VIEW: 'Membuka profil', PROFILE_UPDATE: 'Mengubah profil',
  SESSION_REVOKED: 'Mencabut sesi', OTHER_SESSIONS_REVOKED: 'Mencabut sesi lain', SESSION_CLEANUP: 'Membersihkan sesi',
  CREDENTIAL_VIEW: 'Melihat kredensial', CREDENTIAL_CHECK: 'Memeriksa kredensial',
  CREDENTIAL_UPDATE: 'Mengubah kredensial', CREDENTIAL_DELETE: 'Menghapus kredensial',
  ADMIN_USER_CREATED: 'Membuat akun', ADMIN_USER_ACTIVATED: 'Mengaktifkan akun',
  ADMIN_USER_DEACTIVATED: 'Menonaktifkan akun', ADMIN_ROLE_CHANGED: 'Mengubah peran',
  ADMIN_PASSWORD_RESET: 'Mengatur ulang kata sandi', ADMIN_SESSIONS_ENDED: 'Mengakhiri sesi',
  ADMIN_USER_DELETED: 'Menghapus akun', ADMIN_DEMO_CLEARED: 'Menghapus akun demo',
  ADMIN_JOB_CANCELLED: 'Membatalkan job crawl', ADMIN_JOBS_STOPPED: 'Menghentikan semua job crawl'
};

/** "Mengubah peran budi (admin)" dari satu baris catatan aktivitas. */
export function describeAction({ action, metadata }: { action: string; metadata: Record<string, unknown> | null }): string {
  const label = LABELS[action] ?? action.toLowerCase().replace(/_/g, ' ');
  const { target, role, keyword } = metadata ?? {};
  const roleLabel = role && (role === 'admin' ? 'Admin' : 'Pengguna');
  const detail = roleLabel || (keyword && `"${keyword}"`);
  return [label, target, detail && `(${detail})`].filter(Boolean).join(' ');
}

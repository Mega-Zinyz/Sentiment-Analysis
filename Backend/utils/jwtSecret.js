const crypto = require('crypto');

/**
 * Kode ini publik, jadi tidak boleh ada secret cadangan yang tertulis di sini: siapa pun bisa
 * memakainya untuk memalsukan token. Tanpa JWT_SECRET dipakai nilai acak, dan semua sesi
 * berakhir saat server dinyalakan ulang.
 */
if (!process.env.JWT_SECRET) {
  console.warn('⚠️  JWT_SECRET belum diatur. Memakai nilai acak; semua pengguna harus login ulang setelah server restart.');
}

module.exports = process.env.JWT_SECRET || crypto.randomBytes(48).toString('hex');

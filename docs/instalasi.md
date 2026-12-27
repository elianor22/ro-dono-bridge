# Panduan instalasi

Dari clone sampai dashboard terbuka di komputermu. Bagian terakhir membahas deploy ke Vercel.

## 1. Siapkan dulu

- [Git](https://git-scm.com/downloads)
- [Node.js](https://nodejs.org) 22 atau lebih baru. Cek dengan `node -v`.
- Project [Supabase](https://supabase.com/dashboard) yang baru dan masih kosong. Simpan password database yang kamu buat di sana.

## 2. Clone dan install

```sh
git clone https://github.com/elianor22/ro-dono-bridge.git
cd ro-dono-bridge
npm install
```

## 3. Jalankan setup

```sh
npm run setup
```

Setup bertanya dalam bahasa Inggris, satu per satu:

| Pertanyaan | Isi dengan |
| --- | --- |
| `Connection string` | Di Supabase, klik **Connect**, lalu salin connection string **Session pooler**. Biarkan tulisan `[YOUR-PASSWORD]` apa adanya. |
| `Database password` | Password database dari langkah 1 |
| `Publishable key` | Di Supabase, buka **Settings > API Keys**. Awalannya `sb_publishable_`. |
| `Admin email` | Email untuk login ke dashboard |
| `Password` dan `Repeat password` | Password baru untuk dashboard, minimal 10 karakter |

Password tidak terlihat saat diketik. Itu normal, ketik saja lalu tekan Enter.

Setelah itu setup membuat file `.env`, tabel database, dan akun admin, lalu menginstall paket dashboard. Tunggu sampai muncul `Setup finished`.

Kalau berhenti di tengah jalan, jalankan `npm run setup` lagi. Pengaturan yang sudah tersimpan tidak ditanyakan ulang.

> **Jangan bagikan file `.env`.** Isinya password database kamu.

## 4. Buka dashboard

```sh
npm run dev
```

Buka http://localhost:5173, lalu login dengan email dan password admin tadi. Tekan `Ctrl+C` di terminal untuk menghentikannya.

Baca dulu [risiko di Roblox](../README.md#risiko-di-roblox), lalu lanjutkan dengan [menghubungkan Roblox](../README.md#hubungkan-ke-roblox) dan [platform donasi](../README.md#hubungkan-platform-donasi).

## Kalau ada masalah

| Pesan | Solusi |
| --- | --- |
| `That is not a Supabase connection string` | Salin ulang dari **Connect > Session pooler**. Awalannya `postgresql://`. |
| `Could not connect` | Cek password database. Kamu bisa membuat password baru di pengaturan database Supabase. |
| `The publishable key starts with sb_publishable_` | Kamu menyalin key yang lain. Jangan pernah memakai key `sb_secret_`. |
| `Invalid environment configuration` | File `.env` belum ada atau belum lengkap. Jalankan `npm run setup`. |
| `Port 3000 is already in use` | Port itu dipakai program lain, atau aplikasi ini masih jalan di terminal lain. Tutup dulu. Hal yang sama berlaku untuk port 5173. |

## Deploy ke Vercel

> **Cek dulu paketnya.** Paket gratis (Hobby) hanya untuk pemakaian pribadi dan non-komersial. Baca [ketentuannya](https://vercel.com/docs/limits/fair-use-guidelines) sebelum memakainya untuk menerima donasi. Pilihan hosting lain ada di [README](../README.md#deploy).

1. Selesaikan langkah 1 sampai 4 di komputermu. Tabel database dan akun admin dibuat oleh `npm run setup`, bukan oleh Vercel.
2. Fork repo ini ke akun GitHub kamu.
3. Di Vercel, buat project baru dan import repo hasil fork tadi. Pengaturan build tidak perlu diubah.
4. Sebelum menekan **Deploy**, isi tiga environment variable ini dengan nilai dari file `.env`:

   - `SUPABASE_URL`
   - `SUPABASE_PUBLISHABLE_KEY`
   - `DATABASE_URL`

5. Tekan **Deploy**.
6. Buka `https://alamat-kamu.vercel.app/api/health`. Hasilnya harus `{"ok":true,"status":"healthy"}`.
7. Login ke dashboard di alamat itu. Di halaman **Integrasi**, salin ulang script `InfoBridge` ke game kamu, lalu pasang alamat webhook yang baru di setiap platform donasi.
8. Tambahkan secret `ro_dono_bridge_key` untuk game yang sudah live, seperti di [README](../README.md#hubungkan-ke-roblox).

Kalau environment variable diubah, deploy ulang supaya nilainya terpakai.

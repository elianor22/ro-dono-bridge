# ro-dono-bridge

Menampilkan donasi Saweria, Trakteer, dan SociaBuzz langsung di dalam game Roblox, lengkap dengan dashboard admin dan halaman donasi. Gratis dan open source (MIT).

> **Baca dulu [risiko di Roblox](#risiko-di-roblox).** Menampilkan donasi dari luar Roblox di dalam game bisa dianggap melanggar aturan Roblox.

## Yang dibutuhkan

- [Node.js](https://nodejs.org) 22 atau lebih baru
- Akun [Supabase](https://supabase.com) dengan satu project baru yang masih kosong. Simpan password database-nya.

## Pasang

```sh
git clone https://github.com/elianor22/ro-dono-bridge.git
cd ro-dono-bridge
npm install
npm run setup
npm run dev
```

`npm run setup` meminta connection string, password database, dan publishable key dari Supabase, lalu email dan password untuk login dashboard. Selebihnya otomatis: file `.env` dan tabel database. Aman dijalankan ulang; pengaturan yang sudah ada tidak diubah.

Setelah itu buka http://localhost:5173, login, lalu ikuti **Langkah memulai** di dashboard.

**Cara singkat:** setelah clone, klik dua kali `start.cmd` di Windows, atau jalankan `sh start.sh` di Mac dan Linux. Script ini menginstall, menjalankan setup, mem-build, lalu menyalakan aplikasi di http://localhost:3000. Langkah yang sudah selesai dilewati, jadi pakai script yang sama setiap kali ingin menyalakannya.

Baru pertama kali, atau ada pesan error? Ikuti [panduan instalasi](docs/instalasi.md).

## Risiko di Roblox

ro-dono-bridge hanya perantara: meneruskan data donasi dari platform ke game kamu. Project ini tidak berafiliasi dengan Roblox dan tidak disetujui oleh Roblox. Pemilik game bertanggung jawab atas game dan akunnya sendiri.

[Community Standards Roblox](https://about.roblox.com/community-standards) antara lain melarang:

- mengakali sistem pembayaran Roblox, termasuk dengan memberi imbalan tidak langsung;
- mengarahkan pemain ke situs atau layanan di luar Roblox, kecuali lewat fitur Social Links resmi.

Aturan itu tidak menyebut alert donasi secara khusus, jadi keputusannya ada di moderator Roblox. Alert yang menampilkan nama donatur dan nominal bisa dianggap imbalan atas pembayaran di luar Roblox. Akibatnya bisa sampai game diturunkan atau akun kena sanksi.

Kalau tetap memakainya:

- Jangan memberi item, rank, atau keuntungan lain di game sebagai balasan donasi.
- Jangan menaruh link, QR, nama platform donasi, atau alamat `/donate` di dalam game.
- Jangan menghapus filter teks di script `InfoBridge`.
- Baca aturan terbaru di situs Roblox, karena bisa berubah kapan saja.

Langkah di atas mengurangi risiko, bukan menghilangkannya. Cara yang diizinkan Roblox untuk menerima dukungan di dalam game adalah transaksi Robux, asal jelas bahwa pemain tidak mendapat imbalan apa pun.

## Hubungkan ke Roblox

1. Di Studio, buka **File > Experience Settings > Security**, lalu aktifkan **Allow HTTP Requests**.
2. Di dashboard, buka **Pengaturan** (ikon di kanan atas), tekan **Buat key**, lalu salin key-nya. Key hanya ditampilkan sekali.
3. Kembali ke halaman **Security** di Studio, tambahkan **Local Secret** bernama `ro_dono_bridge_key` dengan key tadi.
4. Di dashboard, halaman **Integrasi**, salin kedua script ke lokasi yang tertulis di sana.
5. Tekan Play di Studio, lalu di bagian **Tes alert** halaman yang sama, isi username kamu dan tekan **Kirim tes**.

Untuk game yang sudah live, tambahkan secret yang sama di [Creator Dashboard](https://create.roblox.com/dashboard/creations) > game kamu > **Secrets**, dengan domain tempat aplikasi ini di-deploy.

Alert muncul di server tempat donatur bermain. Donatur dikenali dari username Roblox yang ditulis sebagai nama donatur, atau sebagai `@username` di pesan.

## Hubungkan platform donasi

Platform donasi hanya bisa mengirim ke alamat publik HTTPS.

- **Untuk mencoba:** pasang [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), lalu jalankan `npm run dev:tunnel`. Alamat webhook tampil di terminal dan berubah setiap kali dijalankan.
- **Untuk dipakai sungguhan:** [deploy](#deploy) ke Vercel atau hosting lain.

Salin alamat webhook ke pengaturan Saweria, Trakteer, atau SociaBuzz. Lalu isi username dan stream key atau webhook token di halaman **Integrasi**, dan nyalakan platformnya. Letak menu dan key di tiap platform tertulis di halaman itu, di bagian **Cara menghubungkan**.

Kalau donatur menulis nama asli, bukan username Roblox, donasinya menunggu di halaman **Input manual**. Isi username yang benar di sana, lalu alert muncul di game. Di halaman yang sama kamu bisa menambah donasi yang tidak lewat platform, misalnya transfer bank.

Halaman donasi untuk pemain ada di `/donate`. Cukup bagikan satu alamat itu: form Trakteer terbuka langsung di dalam halaman, sedangkan Saweria dan SociaBuzz terbuka di jendela kecil karena keduanya tidak mengizinkan halamannya ditampilkan di web lain.

## Deploy

Jalankan `npm run setup` di komputermu dulu. Tabel database dan akun admin untuk versi online dibuat di sana. Setelah itu pilih salah satu:

| Tempat | Cara |
| --- | --- |
| Vercel | [Deploy ke Vercel](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Felianor22%2Fro-dono-bridge&env=SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,DATABASE_URL) |
| Render | [Deploy ke Render](https://render.com/deploy?repo=https://github.com/elianor22/ro-dono-bridge) |
| Railway, Fly.io, VPS dengan Docker | Pakai `Dockerfile` yang sudah ada |
| VPS tanpa Docker | `sh start.sh` |
| Hosting Node.js lain | Build: `npm install --include=dev && npm run build`. Start: `npm start` |

Dashboard dan API berjalan bersama dalam satu aplikasi dan satu alamat, jadi cukup satu service. `npm run build` mem-build keduanya, dan `npm start` menjalankan keduanya.

Isi tiga environment variable ini dengan nilai dari `.env`: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, dan `DATABASE_URL`. Selebihnya otomatis di Vercel, Render, dan Railway. Di belakang Nginx atau Cloudflare, tambahkan `TRUST_PROXY=1`.

Paket gratis punya batas:

- **Vercel Hobby** hanya untuk pemakaian pribadi dan non-komersial. Baca [ketentuannya](https://vercel.com/docs/limits/fair-use-guidelines) sebelum memakainya untuk menerima donasi. Kuotanya cukup untuk sekitar 3 server game yang menyala terus.
- **Render Free** tertidur setelah 15 menit tanpa pengunjung, jadi donasi bisa terlambat atau gagal diterima.

Setelah online, salin ulang script `InfoBridge` dan alamat webhook dari dashboard versi online. Langkah lengkapnya ada di [panduan instalasi](docs/instalasi.md#deploy-ke-vercel).

## Perbarui

```sh
git pull
npm install
npm run setup
```

`npm run setup` menambahkan perubahan database yang baru. File `.env` dan data donasi tidak diubah. Kalau aplikasinya sudah online, deploy ulang setelah itu.

## Opsional

- **Alert lebih cepat.** Secara default game mengecek donasi baru setiap 10 detik. Isi **Universe ID** dan **Open Cloud key** di **Pengaturan** supaya donasi langsung dikirim ke game.
- **Simpan riwayat lebih lama.** Donasi yang lebih lama dari 30 hari dihapus otomatis, termasuk yang belum tampil di game. Ubah dengan `DB_RETENTION_DAYS` di `.env`, paling lama 365.
- **Pengaturan lain** ada di [.env.example](.env.example). Opsi lanjutan untuk developer ada di [src/config/env.ts](src/config/env.ts). Semuanya punya nilai default.
- **Tambah admin:** `npm run admin:create`

## Kontak

Ada bug, pertanyaan, atau butuh versi custom? Buka [issue](https://github.com/elianor22/ro-dono-bridge/issues).

<!-- Aktifkan setelah web donasi online, bersama .github/FUNDING.yml:
## Dukung project ini

Project ini gratis. Kalau terbantu, kamu bisa [berdonasi](https://your-donation-site.example) supaya pengembangannya terus jalan.
-->

## Lisensi

[MIT](LICENSE). Bebas dipakai, diubah, dan dijual kembali.

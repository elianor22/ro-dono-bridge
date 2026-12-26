# ro-dono-bridge

Menampilkan donasi Saweria, Trakteer, dan SociaBuzz langsung di dalam game Roblox, lengkap dengan dashboard admin dan halaman donasi. Gratis dan open source (MIT).

## Yang dibutuhkan

- [Node.js](https://nodejs.org) 20 atau lebih baru
- Akun [Supabase](https://supabase.com) dengan satu project baru yang masih kosong. Simpan password database-nya.

## Pasang

```sh
git clone https://github.com/elianor22/ro-dono-bridge.git
cd ro-dono-bridge
npm install
npm run setup
npm run dev
```

`npm run setup` meminta connection string, password database, dan publishable key dari Supabase, lalu email dan password untuk login dashboard. Selebihnya otomatis: file `.env`, kunci rahasia, dan tabel database. Aman dijalankan ulang; pengaturan yang sudah ada tidak diubah.

Setelah itu buka http://localhost:5173, login, lalu buka halaman **Integration**.

Baru pertama kali, atau ada pesan error? Ikuti [panduan instalasi](docs/instalasi.md).

## Hubungkan ke Roblox

1. Di Studio, buka **File > Experience Settings > Security**, lalu aktifkan **Allow HTTP Requests**.
2. Di halaman yang sama, tambahkan **Local Secret** bernama `ro_dono_bridge_key`. Isinya nilai `ROBLOX_API_KEY` dari file `.env`.
3. Di dashboard, halaman **Integration**, salin kedua script ke lokasi yang tertulis di sana.
4. Tekan Play di Studio, lalu kirim **Roblox test alert** dari dashboard dengan **Send via polling**.

Untuk game yang sudah live, tambahkan secret yang sama di [Creator Dashboard](https://create.roblox.com/dashboard/creations) > game kamu > **Secrets**, dengan domain tempat aplikasi ini di-deploy.

Alert muncul di server tempat donatur bermain. Donatur dikenali dari username Roblox yang ditulis sebagai nama donatur, atau sebagai `@username` di pesan.

## Hubungkan platform donasi

Platform donasi hanya bisa mengirim ke alamat publik HTTPS.

- **Untuk mencoba:** pasang [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), lalu jalankan `npm run dev:tunnel`. Alamat webhook tampil di terminal dan berubah setiap kali dijalankan.
- **Untuk dipakai sungguhan:** deploy ke server atau hosting Node.js.

Salin alamat webhook ke pengaturan Saweria, Trakteer, atau SociaBuzz. Lalu isi username dan stream key atau webhook token di halaman **Integration**, dan nyalakan platformnya.

Halaman donasi untuk pemain ada di `/donate`. Cukup bagikan satu alamat itu: form Trakteer terbuka langsung di dalam halaman, sedangkan Saweria dan SociaBuzz terbuka di jendela kecil karena keduanya tidak mengizinkan halamannya ditampilkan di web lain.

## Deploy

```sh
npm install --include=dev
npm run build
npm start
```

Isi environment variable di hosting dengan empat nilai dari `.env`: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `DATABASE_URL`, dan `ROBLOX_API_KEY`. Dua yang pertama harus sudah ada saat build. Tambahkan `NODE_ENV=production`, dan `TRUST_PROXY=1` jika aplikasi berada di belakang proxy seperti Nginx, Cloudflare, Render, atau Railway.

Setelah online, salin ulang script `DonationBridge` dari dashboard versi online supaya alamatnya terisi otomatis.

## Opsional

- **Alert lebih cepat.** Secara default game mengecek donasi baru setiap 10 detik. Isi `ROBLOX_UNIVERSE_ID` dan `ROBLOX_OPEN_CLOUD_KEY` supaya donasi langsung dikirim ke game.
- **Pengaturan lain** ada di [.env.example](.env.example). Semuanya punya nilai default.
- **Tambah admin:** `npm run admin:create`

## Kontak

Ada bug, pertanyaan, atau butuh versi custom? Buka [issue](https://github.com/elianor22/ro-dono-bridge/issues).

<!-- Aktifkan setelah web donasi online, bersama .github/FUNDING.yml:
## Dukung project ini

Project ini gratis. Kalau terbantu, kamu bisa [berdonasi](https://your-donation-site.example) supaya pengembangannya terus jalan.
-->

## Lisensi

[MIT](LICENSE). Bebas dipakai, diubah, dan dijual kembali.

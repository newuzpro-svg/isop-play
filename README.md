# HDRezka Cinema — Telegram Bot & Maxsus Mobil Player

`https://hdrezka.film/new/` dagi eng yangi kinolar va seriallarni **Telegram ichida, pastdan ochiladigan menyu** va **Android / iOS uchun optimallashtirilgan maxsus HTML5/HLS player** bilan ko‘rish tizimi.

## Imkoniyatlar
- **Pastdagi doimiy menyu** (`ReplyKeyboardMarkup` + Telegram **Chat Menu Button** — «🎬 Kinolar»)
- **Maxsus reklamasiz player** (iOS Safari uchun native HLS, Android/Telegram WebView uchun `hls.js`)
- **Qulay mobil boshqaruv:**
  - Chap/o‘ng tomonga 2 marta bosish: **-10s / +10s**
  - Tezlik (`0.5x` – `2x`), Sifat (`Auto`, `720p`, `1080p`...), Ovoz treklari
  - **Picture-in-Picture (PiP)** va **Fullscreen** (Android’da avtomatik gorizontal burish)
  - Ekran nisbati: **Mos** / **To‘la**
  - Ko‘rgan joyingizdan **davom ettirish** (avtomatik saqlanadi)
  - **Saqlanganlar (Sevimlilar)** bo‘limi
- **Zaxira playerlar:** Agar asosiy HLS oqim ishlamasa, `Pleyer 1/2/3` ga bir tugma bilan o‘tish mumkin.
- **Qidiruv:** Bot chatiga istalgan kino nomini yozsangiz yoki Mini App ichidan qidirsangiz topib beradi.

## Ishga tushirish

1. `.env.example` faylidan nusxa olib `.env` yarating:
   ```powershell
   Copy-Item .env.example .env
   ```
2. Telegram’da **@BotFather** dan yangi bot oching (`/newbot`) va tokenni `.env` ga yozing:
   ```env
   BOT_TOKEN=123456789:ABCDEF...
   ```
3. Telegram Mini App ishlashi uchun **HTTPS manzil** kerak. Sinov uchun eng oson yo‘l — Cloudflare Tunnel yoki ngrok:
   ```powershell
   # Cloudflare Tunnel (bepul, ro‘yxatdan o‘tish shart emas):
   cloudflared tunnel --url http://localhost:3000
   ```
   Olingan `https://....trycloudflare.com` manzilini `.env` ga yozing:
   ```env
   WEBAPP_URL=https://xxxx.trycloudflare.com
   ```
4. Server va botni ishga tushiring:
   ```powershell
   npm start
   ```
5. Telegram’da botingizga `/start` bosing — pastda menyu va chap burchakda **🎬 Kinolar** tugmasi chiqadi!

> **Eslatma:** `.env` ni yaratmasdan ham `npm start` qilsangiz, brauzerda `http://localhost:3000` orqali sayt va playerni darhol sinab ko‘rishingiz mumkin.

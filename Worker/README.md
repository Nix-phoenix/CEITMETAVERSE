# CEIT Metaverse บน Cloudflare (ปิดคอมได้)

โฟลเดอร์นี้คือ backend เวอร์ชันใหม่ที่รันบน Cloudflare ทั้งหมด แทน `Script/DataBase` (Express + PostgreSQL + Docker)

| ส่วน | เดิม | ใหม่ |
|---|---|---|
| หน้าเว็บ (`WebPage/`) | Cloudflare Pages | Cloudflare Pages (เหมือนเดิม) |
| API | Express บนคอม + Cloudflare tunnel | **Cloudflare Worker** (`src/`) |
| ฐานข้อมูล | PostgreSQL ใน Docker | **Cloudflare D1** (`migrations/`) |
| ไฟล์เกม / รูป | โฟลเดอร์ `uploads/` | **Cloudflare R2** |

ใช้แผนฟรีของ Cloudflare ได้ ส่วน R2 ต้องผูกบัตรก่อนเปิดใช้ แม้จะใช้ไม่เกินโควตาฟรีก็ตาม

---

## Deploy ครั้งแรก (ทำบนคอมของคุณ ครั้งเดียว ~10 นาที)

ต้องมี Node.js 18+ (มีอยู่แล้วเพราะใช้กับโปรเจกต์เดิม)

1. เปิด R2: https://dash.cloudflare.com → **R2 Object Storage** → เปิดใช้งาน (ระบบจะขอบัตร)
2. เปิด PowerShell หรือ Command Prompt ในโฟลเดอร์ `Worker` แล้วรัน

   ```
   npm install
   npx wrangler login
   npm run setup
   ```

   - `wrangler login` จะเปิดเบราว์เซอร์ให้กดอนุญาต
   - `npm run setup` สร้าง D1 + R2 + ตาราง, deploy Worker และแก้ `WebPage/env.js` ให้ชี้ไปที่ API ใหม่ให้เอง
   - ถ้า `.env` เดิมมี `JWT_SECRET`, `GOOGLE_CLIENT_ID`, `ALLOWED_ORIGIN` จะคัดลอกมาใช้ต่ออัตโนมัติ (ผู้ใช้ที่ล็อกอินค้างไว้ไม่หลุด)
   - ถ้าบัญชียังไม่มี `workers.dev` subdomain ระบบอาจให้ตั้งชื่อครั้งแรก ทำตามที่ขึ้นบนจอ
3. **ย้ายข้อมูลเดิม** (ข้ามได้ถ้าอยากเริ่มใหม่) ต้องเปิด Docker ของระบบเดิม (`run-dev.bat`) ไว้ก่อน

   ```
   npm run import-data      # ผู้ใช้และเกมจาก PostgreSQL → D1 (รันซ้ำได้)
   npm run upload-files     # ไฟล์ใน uploads/ → R2 (รันซ้ำได้)
   ```

   หลังเสร็จให้ลบไฟล์ `Worker/d1-data.sql` เพราะมีอีเมลและ hash รหัสผ่าน
4. Deploy หน้าเว็บใหม่ (เพราะ `WebPage/env.js` กับ `WebPage/AddPage.html` เปลี่ยน) ด้วยวิธีเดิมที่ใช้อยู่ เช่น commit + push หรือ

   ```
   npx wrangler pages deploy ../WebPage
   ```

5. ตรวจ: เปิด `https://<ชื่อ worker>.workers.dev/health` ต้องได้ `{"status":"ok"}` แล้วลองล็อกอิน เปิดเกม และอัปโหลดเกมเล็ก ๆ บนเว็บจริง

เมื่อทุกอย่างใช้ได้ ปิด Docker, ปิด tunnel และปิดคอมได้เลย

---

## แก้โค้ดแล้ว deploy ใหม่

```
npm run deploy
```

ค่าตั้งต่าง ๆ อยู่ใน `wrangler.jsonc` → `vars` (เช่น `ALLOWED_ORIGIN`, `GOOGLE_CLIENT_ID`, ขนาดไฟล์สูงสุด)

ตั้งผู้ใช้เป็นแอดมิน:

```
npx wrangler d1 execute ceit-db --remote --command "UPDATE users SET role='ADMIN' WHERE username='ชื่อผู้ใช้'"
```

ดู log สด: `npx wrangler tail`

## รันบนเครื่อง (ไม่ต้องใช้ Docker)

```
copy .dev.vars.example .dev.vars     (แล้วใส่ JWT_SECRET)
npm run db:migrate:local
npm run dev                          → http://localhost:5000
```

`WebPage/env.js` จะใช้ `http://localhost:5000` อัตโนมัติเมื่อเปิดหน้าเว็บจากเครื่องตัวเอง (เช่น VS Code Live Server)

---

## สิ่งที่เปลี่ยนจากระบบเดิม

- **อัปโหลดเกม:** เบราว์เซอร์แตก ZIP เองแล้วส่งทีละไฟล์ (`POST /games/upload` → `PUT /games/:id/files/...` → `POST /games/:id/upload/finish`) เพราะ Cloudflare รับคำขอได้ไม่เกิน 100 MB และ Worker แผนฟรีแตก ZIP ใหญ่ไม่ไหว
  - **ไฟล์เดียวในเกมต้องไม่เกิน 95 MB** ทั้งเกมรวมได้ถึง 2 GB ถ้าไฟล์ `.data` หรือ `.wasm` ใหญ่เกิน ให้เปิด Compression (Brotli/Gzip) ใน Unity Player Settings
  - เกมที่อัปโหลดไม่เสร็จจะถูกลบอัตโนมัติวันละครั้ง
  - `POST /addGame` แบบเดิมตอบ 410 (หน้าเว็บใหม่ไม่ใช้แล้ว)
- **รหัสผ่าน:** hash ใหม่เป็น PBKDF2 (Web Crypto) รหัสผ่าน bcrypt เดิมยังใช้ล็อกอินได้ และถูกแปลงเป็น PBKDF2 ตอนล็อกอินครั้งแรก
- **ไม่มี `/docs` (Swagger)** แล้ว ส่วน endpoint อื่นและรูปแบบข้อมูลเหมือนเดิมทั้งหมด
- โค้ดเดิมใน `Script/DataBase` ยังอยู่ ใช้ย้อนกลับได้

## ข้อจำกัดที่ควรรู้ (แผนฟรี)

- Worker ได้ CPU 10 ms ต่อคำขอ การล็อกอินกับสมัครสมาชิกใช้ CPU มากที่สุดเพราะต้อง hash รหัสผ่าน ตั้งไว้ที่ PBKDF2 60,000 รอบให้พอดีกับเพดานนี้
  - **ผู้ใช้เก่าที่ใช้รหัสผ่าน (bcrypt) ล็อกอินครั้งแรกอาจเจอ error 1102** เพราะ bcrypt ช้ากว่า ถ้าเกิดขึ้นบ่อย ทางแก้คือใช้แผน Workers Paid ($5/เดือน) หรือให้ผู้ใช้นั้นสมัครใหม่ / ล็อกอินด้วย Google
  - ถ้าใช้แผน Paid ให้เพิ่ม `PBKDF2_ITERATIONS` เป็น `100000`
- 100,000 คำขอต่อวัน (การเปิดเกม 1 ครั้ง ≈ 10–20 คำขอ)
- R2 ฟรี 10 GB และไม่คิดค่าโหลดไฟล์ออก

## การทดสอบที่ทำแล้ว

ทดสอบบน `wrangler dev` (Cloudflare runtime จำลองในเครื่อง) ยังไม่ได้ deploy จริง

- ชุดทดสอบ API 71 รายการ: สมัคร/ล็อกอิน/ล็อกเอาท์ทุกเครื่อง, token เก่าจากเซิร์ฟเวอร์ Express ใช้ได้, รหัส bcrypt เดิมล็อกอินได้และถูกแปลง, ล็อกหลังผิด 10 ครั้ง, โปรไฟล์/รูป/เปลี่ยนรหัส/ลบบัญชี, อัปโหลด-แก้-ลบเกม, สิทธิ์เจ้าของ, path traversal, ไฟล์ชื่อไทยและมีช่องว่าง, `.br` / `.gz` ของ Unity, Range/ETag, CORS, ล้างงานอัปโหลดค้าง
- อัปโหลดเกม Unity จริง (Nuksuksa ทั้งแบบปกติและแบบ Brotli) ผ่านหน้า `AddPage.html` ใน Chrome แล้วเปิดเล่นผ่าน `/play` ใน iframe: Unity โหลดและเริ่มทำงาน
- ย้ายข้อมูลจาก PostgreSQL จริง (ชื่อไทย, ขึ้นบรรทัดใหม่, `'`, tags, ผู้ใช้ Google, แอดมิน) และอัปโหลดไฟล์เกมขึ้น R2 ด้วยสคริปต์

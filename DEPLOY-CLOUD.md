# Deploy แบบคลาวด์ (ไม่ต้องเปิดคอมทิ้งไว้)

**วิธีที่ใช้ตอนนี้: ทุกอย่างบน Cloudflare** ดูขั้นตอนที่ [`Worker/README.md`](Worker/README.md)
(Workers + D1 + R2 ไม่ต้องใช้ Docker หรือเซิร์ฟเวอร์ของตัวเอง)

---

## ทางเลือกอื่น: รัน backend เดิม (Express) บนโฮสต์ที่รัน Docker ได้

ถ้าวันหนึ่งอยากกลับไปใช้ `Script/DataBase` บน Render / Railway / Fly.io / VPS
เซิร์ฟเวอร์เดิมรองรับการเก็บไฟล์ใน R2 แล้ว ด้วยตัวแปร `STORAGE_DRIVER=s3`
(ดูค่าใน `.env.example` หัวข้อ File storage และสคริปต์ `npm run migrate-uploads` ใน `Script/DataBase`)
ส่วนฐานข้อมูลใช้ PostgreSQL ที่โฮสต์ให้ เช่น Neon โดยตั้ง `DATABASE_URL`

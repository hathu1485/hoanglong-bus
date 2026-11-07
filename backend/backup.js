// Sao lưu database PostgreSQL (Daily Backup). Chạy: npm run backup
// Yêu cầu công cụ pg_dump có sẵn trên máy chạy lệnh này (đi kèm khi cài PostgreSQL,
// hoặc cài riêng gói "postgresql-client" nếu máy không cài PostgreSQL đầy đủ).
// Nên đặt lịch chạy tự động mỗi ngày bằng Task Scheduler (Windows) hoặc cron (Linux/Mac) — xem README.md

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

if (!process.env.DATABASE_URL) {
  console.error('❌ Thiếu DATABASE_URL trong file .env');
  process.exit(1);
}

const backupDir = path.join(__dirname, 'backups');
const RETENTION_DAYS = 30;
if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
const destPath = path.join(backupDir, `hoanglong-${stamp}.sql`);

try {
  execFileSync('pg_dump', [process.env.DATABASE_URL, '-f', destPath, '--no-owner', '--no-privileges']);
  console.log(`✔ Đã sao lưu database → ${destPath}`);
} catch (e) {
  console.error('❌ Sao lưu thất bại. Kiểm tra đã cài pg_dump (đi kèm PostgreSQL client) chưa.');
  console.error(e.message);
  process.exit(1);
}

const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
let removed = 0;
for (const file of fs.readdirSync(backupDir)) {
  const filePath = path.join(backupDir, file);
  if (fs.statSync(filePath).mtimeMs < cutoff) { fs.unlinkSync(filePath); removed++; }
}
if (removed > 0) console.log(`🧹 Đã xóa ${removed} bản sao lưu cũ hơn ${RETENTION_DAYS} ngày`);
console.log(`📦 Hiện có ${fs.readdirSync(backupDir).length} bản sao lưu tại backend/backups/`);

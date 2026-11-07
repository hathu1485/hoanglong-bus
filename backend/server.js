require('dotenv').config();
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const path = require('path');

// Chế độ production (khi triển khai thật): bắt buộc phải có khóa bí mật JWT riêng.
// Nếu dùng khóa mặc định trong mã nguồn, ai cũng có thể tự tạo token giả mạo quyền admin.
const KNOWN_DEFAULT_SECRETS = ['hoanglong-bus-secret-key-2026', 'hoanglong-bus-secret-key-2026-change-in-production'];
if (process.env.NODE_ENV === 'production') {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 24 || KNOWN_DEFAULT_SECRETS.includes(s)) {
    console.error('❌ Chế độ production yêu cầu biến môi trường JWT_SECRET là một chuỗi ngẫu nhiên dài (≥ 24 ký tự) và KHÔNG được dùng giá trị mặc định.');
    console.error('   Gợi ý tạo khóa: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
    process.exit(1);
  }
}

const db = require('./db');
const { startTicketExpiryJob } = require('./jobs/expireTickets');

const { rateLimit } = require('./middleware/rateLimit');

if (process.env.NODE_ENV !== 'production' && !process.env.JWT_SECRET) {
  console.warn('⚠ Đang dùng khóa JWT mặc định (chỉ dành cho máy cá nhân). Hãy đặt JWT_SECRET trước khi triển khai thật.');
}

const app = express();
// Phía sau proxy/hosting (Render, Railway, Nginx...) cần bật để req.ip là IP thật của khách: TRUST_PROXY=1
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
app.disable('x-powered-by');
// Tiêu đề bảo mật cơ bản (NFR06). CSP không bật vì giao diện dùng Tailwind CDN và script nội tuyến.
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin'
  });
  next();
});
// CORS: giao diện được phục vụ cùng máy chủ nên mặc định không cần mở CORS cho miền khác.
// Nếu tách frontend sang miền riêng, đặt CORS_ORIGIN=https://ten-mien-cua-ban (nhiều miền cách nhau dấu phẩy).
if (process.env.CORS_ORIGIN) {
  app.use(cors({ origin: process.env.CORS_ORIGIN.split(',').map(s => s.trim()) }));
}
app.use(express.json({ limit: '100kb' }));
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

// Chống dò mật khẩu / OTP / spam tạo tài khoản
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, message: 'Quá nhiều yêu cầu đăng nhập/xác thực, vui lòng thử lại sau 15 phút' });
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth/forgot-password', authLimiter);
app.use('/api/auth/reset-password', authLimiter);
app.use('/api/tickets/lookup', rateLimit({ windowMs: 15 * 60 * 1000, max: 60, message: 'Tra cứu quá nhiều lần, vui lòng thử lại sau' }));

app.use('/api/auth', require('./routes/auth'));
app.use('/api/vehicles', require('./routes/vehicles'));
app.use('/api/drivers', require('./routes/drivers'));
app.use('/api/routes', require('./routes/routes_'));
app.use('/api/trips', require('./routes/trips'));
app.use('/api/seats', require('./routes/seats'));
app.use('/api/tickets', require('./routes/tickets'));
app.use('/api/payment', require('./routes/payment'));
app.use('/api/customers', require('./routes/customers'));
app.use('/api/reports', require('./routes/reports'));

app.get('/api/health', async (req, res) => {
  try {
    await db.dbGet('SELECT 1 AS ok');
    res.json({ ok: true, service: 'Hoang Long Bus API', database: 'connected' });
  } catch (e) {
    res.status(503).json({ ok: false, service: 'Hoang Long Bus API', database: 'unreachable' });
  }
});

// Phục vụ frontend tĩnh
const frontendPath = path.join(__dirname, '..', 'frontend');
app.use(express.static(frontendPath));

// Error handler (bắt cả lỗi từ các route async nhờ next(e))
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Lỗi máy chủ nội bộ' });
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

const PORT = process.env.PORT || 3000;

async function start() {
  await db.init();
  app.listen(PORT, () => {
    console.log(`🚌 Hoàng Long server đang chạy tại http://localhost:${PORT}`);
    startTicketExpiryJob();
  });
}

start().catch((e) => {
  console.error('❌ Không thể khởi động server:', e.message);
  process.exit(1);
});

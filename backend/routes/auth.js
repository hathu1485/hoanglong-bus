const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuid } = require('uuid');
const { dbGet, dbRun } = require('../db');
const { SECRET, authRequired } = require('../middleware/auth');

const router = express.Router();

const PHONE_RE = /^(0|\+?84)\d{8,10}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_MAX_ATTEMPTS = 5; // nhập sai quá số lần này thì OTP bị hủy, phải xin mã mới

// Chuẩn hóa số điện thoại: bỏ khoảng trắng, dấu chấm, gạch ngang (đồng nhất với lúc đặt vé)
const cleanPhone = (p) => String(p || '').replace(/[\s.\-]/g, '');

function sign(user) {
  return jwt.sign({ id: user.id, role: user.role, full_name: user.full_name, phone: user.phone }, SECRET, { expiresIn: '7d' });
}

// Chính sách mật khẩu dùng chung: tối thiểu 6 ký tự, có ít nhất 1 chữ hoa, 1 chữ thường, 1 ký tự đặc biệt.
// Áp dụng cho cả đăng ký / đổi mật khẩu / đặt lại mật khẩu quên — không chỉ kiểm tra ở frontend,
// vì backend mới là nơi quyết định thật sự (frontend có thể bị bỏ qua).
function passwordPolicyError(pw) {
  if (!pw || pw.length < 6) return 'Mật khẩu phải có ít nhất 6 ký tự';
  if (!/[A-Z]/.test(pw)) return 'Mật khẩu phải có ít nhất 1 chữ in hoa';
  if (!/[a-z]/.test(pw)) return 'Mật khẩu phải có ít nhất 1 chữ thường';
  if (!/[^A-Za-z0-9]/.test(pw)) return 'Mật khẩu phải có ít nhất 1 ký tự đặc biệt';
  return null;
}

router.post('/register', async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const full_name = String(req.body.full_name || '').trim();
    const phone = cleanPhone(req.body.phone);
    if (!full_name || !phone || !password) {
      return res.status(400).json({ error: 'Vui lòng nhập đầy đủ họ tên, số điện thoại và mật khẩu' });
    }
    if (full_name.length < 2 || full_name.length > 100) return res.status(400).json({ error: 'Họ tên phải từ 2 đến 100 ký tự' });
    if (!PHONE_RE.test(phone)) return res.status(400).json({ error: 'Số điện thoại không hợp lệ (ví dụ 0912345678)' });
    const cleanEmail = email ? String(email).trim() : '';
    if (cleanEmail && (cleanEmail.length > 100 || !EMAIL_RE.test(cleanEmail))) return res.status(400).json({ error: 'Email không hợp lệ' });
    const pwErr = passwordPolicyError(password);
    if (pwErr) return res.status(400).json({ error: pwErr });
    const exists = await dbGet('SELECT id FROM users WHERE phone = ?', [phone]);
    if (exists) return res.status(409).json({ error: 'Số điện thoại đã được đăng ký' });

    const id = uuid();
    const hash = bcrypt.hashSync(password, 10);
    await dbRun(`INSERT INTO users (id, full_name, phone, email, password_hash, role) VALUES (?,?,?,?,?, 'customer')`,
      [id, full_name, phone, cleanEmail || null, hash]);
    const user = await dbGet('SELECT id, full_name, phone, email, role FROM users WHERE id = ?', [id]);
    res.status(201).json({ user, token: sign(user) });
  } catch (e) { next(e); }
});

router.post('/login', async (req, res, next) => {
  try {
    const phone = cleanPhone(req.body.phone);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const user = await dbGet('SELECT * FROM users WHERE phone = ?', [phone]);
    if (!user || !bcrypt.compareSync(password || '', user.password_hash)) {
      return res.status(401).json({ error: 'Số điện thoại hoặc mật khẩu không đúng' });
    }
    const safeUser = { id: user.id, full_name: user.full_name, phone: user.phone, email: user.email, role: user.role };
    res.json({ user: safeUser, token: sign(safeUser) });
  } catch (e) { next(e); }
});

router.get('/me', authRequired, async (req, res, next) => {
  try {
    const user = await dbGet('SELECT id, full_name, phone, email, role, created_at FROM users WHERE id = ?', [req.user.id]);
    if (!user) return res.status(404).json({ error: 'Không tìm thấy người dùng' });
    res.json({ user });
  } catch (e) { next(e); }
});

// ===== Đổi mật khẩu (khi đã đăng nhập) — dùng chung cho khách hàng & admin =====
router.put('/change-password', authRequired, async (req, res, next) => {
  try {
    const { current_password, new_password } = req.body;
    if (!current_password || !new_password) {
      return res.status(400).json({ error: 'Vui lòng nhập mật khẩu hiện tại và mật khẩu mới' });
    }
    const pwErr = passwordPolicyError(new_password);
    if (pwErr) return res.status(400).json({ error: pwErr });
    const user = await dbGet('SELECT * FROM users WHERE id = ?', [req.user.id]);
    if (!user || !bcrypt.compareSync(current_password, user.password_hash)) {
      return res.status(401).json({ error: 'Mật khẩu hiện tại không đúng' });
    }
    const newHash = bcrypt.hashSync(new_password, 10);
    await dbRun('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, user.id]);
    res.json({ success: true, message: 'Đổi mật khẩu thành công' });
  } catch (e) { next(e); }
});

// ===== Quên mật khẩu: bước 1 — yêu cầu mã xác thực (OTP) =====
router.post('/forgot-password', async (req, res, next) => {
  try {
    const phone = cleanPhone(req.body.phone);
    if (!phone) return res.status(400).json({ error: 'Vui lòng nhập số điện thoại' });

    // Luôn trả cùng một thông báo dù số điện thoại có tài khoản hay không, để không dò được ai đã đăng ký
    const genericOk = { success: true, message: `Nếu số điện thoại ${phone} đã đăng ký, mã xác thực đã được gửi tới số điện thoại đó` };
    const user = await dbGet('SELECT * FROM users WHERE phone = ?', [phone]);
    if (!user) return res.json(genericOk);

    // Chặn gửi lại quá nhanh: OTP có hiệu lực 10 phút, chỉ cho gửi lại sau khi đã qua ít nhất 2 phút
    const RESEND_COOLDOWN_SECONDS = 120;
    const OTP_VALID_MINUTES = 10;
    if (user.reset_otp_expires) {
      const lastSentAt = new Date(user.reset_otp_expires).getTime() - OTP_VALID_MINUTES * 60000;
      const secondsSinceLastSent = (Date.now() - lastSentAt) / 1000;
      if (secondsSinceLastSent < RESEND_COOLDOWN_SECONDS) {
        const wait = Math.ceil(RESEND_COOLDOWN_SECONDS - secondsSinceLastSent);
        return res.status(429).json({ error: `Vui lòng đợi ${wait} giây trước khi yêu cầu gửi lại mã` });
      }
    }

    const otp = String(require('crypto').randomInt(100000, 1000000)); // mã 6 số, sinh bằng bộ sinh số ngẫu nhiên mật mã
    const otpHash = bcrypt.hashSync(otp, 8);
    const expires = new Date(Date.now() + 10 * 60 * 1000); // hết hạn sau 10 phút

    await dbRun('UPDATE users SET reset_otp_hash = ?, reset_otp_expires = ?, reset_otp_attempts = 0 WHERE id = ?', [otpHash, expires, user.id]);

    const { sendOtp } = require('../utils/mailer');
    await sendOtp({ phone: user.phone, email: user.email, otp, purpose: 'reset_password' });

    // Thông báo luôn nói về số điện thoại (đúng với trường khách vừa nhập trên form),
    // bất kể kênh gửi thật sự bên trong là SMS hay email dự phòng (xem utils/mailer.js)
    res.json(genericOk);
  } catch (e) { next(e); }
});

// ===== Quên mật khẩu: bước 2 — xác thực OTP và đặt mật khẩu mới =====
router.post('/reset-password', async (req, res, next) => {
  try {
    const phone = cleanPhone(req.body.phone);
    const otp = String(req.body.otp || '').trim();
    const new_password = req.body.new_password;
    if (!phone || !otp || !new_password) {
      return res.status(400).json({ error: 'Vui lòng nhập đầy đủ số điện thoại, mã xác thực và mật khẩu mới' });
    }
    const pwErr = passwordPolicyError(new_password);
    if (pwErr) return res.status(400).json({ error: pwErr });
    const user = await dbGet('SELECT * FROM users WHERE phone = ?', [phone]);
    if (!user || !user.reset_otp_hash || !user.reset_otp_expires) {
      return res.status(400).json({ error: 'Vui lòng yêu cầu mã xác thực trước' });
    }
    if (new Date(user.reset_otp_expires).getTime() < Date.now()) {
      return res.status(400).json({ error: 'Mã xác thực đã hết hạn, vui lòng yêu cầu mã mới' });
    }
    if ((user.reset_otp_attempts || 0) >= OTP_MAX_ATTEMPTS) {
      await dbRun('UPDATE users SET reset_otp_hash = NULL, reset_otp_expires = NULL, reset_otp_attempts = 0 WHERE id = ?', [user.id]);
      return res.status(429).json({ error: 'Bạn đã nhập sai mã quá nhiều lần, vui lòng yêu cầu mã mới' });
    }
    if (!bcrypt.compareSync(otp, user.reset_otp_hash)) {
      await dbRun('UPDATE users SET reset_otp_attempts = reset_otp_attempts + 1 WHERE id = ?', [user.id]);
      return res.status(400).json({ error: 'Mã xác thực không đúng' });
    }

    const newHash = bcrypt.hashSync(new_password, 10);
    await dbRun('UPDATE users SET password_hash = ?, reset_otp_hash = NULL, reset_otp_expires = NULL, reset_otp_attempts = 0 WHERE id = ?', [newHash, user.id]);

    res.json({ success: true, message: 'Đặt lại mật khẩu thành công, vui lòng đăng nhập lại' });
  } catch (e) { next(e); }
});

// ===== Cập nhật thông tin tài khoản (họ tên, email, SĐT) — dùng chung cho khách hàng & admin =====
// Đổi số điện thoại (dùng để đăng nhập) yêu cầu xác thực lại mật khẩu hiện tại cho an toàn.
router.put('/profile', authRequired, async (req, res, next) => {
  try {
    const { current_password } = req.body;
    const full_name = String(req.body.full_name || '').trim();
    const phone = cleanPhone(req.body.phone);
    const email = req.body.email ? String(req.body.email).trim() : '';
    if (!full_name || !phone) {
      return res.status(400).json({ error: 'Vui lòng nhập đầy đủ họ tên và số điện thoại' });
    }
    if (full_name.length < 2 || full_name.length > 100) return res.status(400).json({ error: 'Họ tên phải từ 2 đến 100 ký tự' });
    if (!PHONE_RE.test(phone)) return res.status(400).json({ error: 'Số điện thoại không hợp lệ (ví dụ 0912345678)' });
    if (email && (email.length > 100 || !EMAIL_RE.test(email))) return res.status(400).json({ error: 'Email không hợp lệ' });
    const user = await dbGet('SELECT * FROM users WHERE id = ?', [req.user.id]);
    if (!user) return res.status(404).json({ error: 'Không tìm thấy người dùng' });

    if (phone !== user.phone) {
      if (!current_password) {
        return res.status(400).json({ error: 'Vui lòng nhập mật khẩu hiện tại để xác nhận đổi số điện thoại' });
      }
      if (!bcrypt.compareSync(current_password, user.password_hash)) {
        return res.status(401).json({ error: 'Mật khẩu hiện tại không đúng' });
      }
      const dup = await dbGet('SELECT id FROM users WHERE phone = ? AND id != ?', [phone, user.id]);
      if (dup) return res.status(409).json({ error: 'Số điện thoại này đã được sử dụng bởi tài khoản khác' });
    }

    await dbRun('UPDATE users SET full_name = ?, email = ?, phone = ? WHERE id = ?', [full_name, email || null, phone, user.id]);

    const updated = await dbGet('SELECT id, full_name, phone, email, role FROM users WHERE id = ?', [user.id]);
    // Cấp lại token mới vì thông tin trong token (họ tên/SĐT) đã thay đổi
    res.json({ user: updated, token: sign(updated), message: 'Cập nhật thông tin tài khoản thành công' });
  } catch (e) { next(e); }
});

module.exports = router;

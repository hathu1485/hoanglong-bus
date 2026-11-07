// ===== Kênh gửi mã xác thực (OTP) =====
// Hiện tại: nếu đã cấu hình SMTP trong .env thì gửi email thật; nếu chưa,
// hệ thống ghi mã ra console máy chủ để nhà phát triển/quản trị viên kiểm thử.
// Khi triển khai thật, chỉ cần thay nội dung hàm sendOtp() bằng tích hợp
// dịch vụ SMS (Twilio, Speedsms, eSMS...) hoặc email thật (SendGrid, SES...).

let transporter = null;
if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
  const nodemailer = require('nodemailer');
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: false,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
  });
}

async function sendOtp({ phone, email, otp, purpose }) {
  const label = purpose === 'reset_password' ? 'đặt lại mật khẩu' : 'xác thực';
  if (transporter && email) {
    try {
      await transporter.sendMail({
        from: process.env.SMTP_FROM || '"Hoàng Long" <no-reply@hoanglong.vn>',
        to: email,
        subject: `Mã xác thực ${label} — Hoàng Long`,
        html: `<p>Mã xác thực của bạn là: <b style="font-size:20px">${otp}</b></p><p>Mã có hiệu lực trong 10 phút. Vui lòng không chia sẻ mã này với bất kỳ ai.</p>`
      });
      return { channel: 'email' };
    } catch (e) {
      console.error('Gửi email thất bại, chuyển sang ghi log console:', e.message);
    }
  }
  // Kênh dự phòng khi chưa cấu hình SMTP (môi trường phát triển/thử nghiệm nội bộ)
  console.log(`\n📩 [Mã xác thực ${label}] SĐT ${phone}${email ? ' / Email ' + email : ''} → OTP: ${otp} (hiệu lực 10 phút)\n`);
  return { channel: 'console' };
}

// ===== Thông báo vé bị hủy (ví dụ: tự động hủy do quá hạn thanh toán) =====
async function notifyTicketCancelled({ phone, email, ticketCode, reasonText }) {
  if (transporter && email) {
    try {
      await transporter.sendMail({
        from: process.env.SMTP_FROM || '"Hoàng Long" <no-reply@hoanglong.vn>',
        to: email,
        subject: `Vé ${ticketCode} đã bị hủy — Hoàng Long`,
        html: `<p>Vé <b>${ticketCode}</b> của bạn đã bị hủy.</p><p>Lý do: ${reasonText}</p><p>Ghế đã được trả lại hệ thống. Nếu vẫn muốn đi chuyến này, vui lòng đặt lại vé mới.</p>`
      });
      return { channel: 'email' };
    } catch (e) {
      console.error('Gửi email thông báo hủy vé thất bại, chuyển sang ghi log console:', e.message);
    }
  }
  console.log(`\n📩 [Thông báo hủy vé] SĐT ${phone}${email ? ' / Email ' + email : ''} → Vé ${ticketCode}: ${reasonText}\n`);
  return { channel: 'console' };
}

module.exports = { sendOtp, notifyTicketCancelled };

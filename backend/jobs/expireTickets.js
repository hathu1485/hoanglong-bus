// ===== UC24: Tự động hủy vé, nhả ghế khi hết hạn =====
// Chạy định kỳ mỗi phút (và mỗi khi có người xem sơ đồ ghế / đặt vé của chuyến — xem utils/booking.js):
//  1. Ghế "Đang giữ" quá hạn 10 phút  -> "Trống".
//  2. Vé chưa hoàn tất thanh toán trong thời hạn giữ chỗ (trạng thái "Chưa thanh toán" / "Thất bại", quá 10 phút)
//     -> "Đã hủy" với lý do "Hết hạn giữ chỗ", ghế trả về "Trống", thông báo cho khách.
// Không xử lý: vé "Chờ xác nhận" (hạn giữ ghế được tạm dừng trong lúc chờ Admin) và vé đã "Đã thanh toán"
// (ghế đã "Đã đặt") — Luồng phụ 1, 2 của UC24. Quy tắc này áp dụng cho CẢ 3 phương thức thanh toán kể cả tiền mặt.
const { expireUnpaidTickets, releaseExpiredHolds, HOLD_MINUTES } = require('../utils/booking');

const CHECK_INTERVAL_MS = 60 * 1000; // kiểm tra mỗi 1 phút

let running = false;

async function expirePendingTickets() {
  if (running) return; // tránh chạy chồng lấn nếu lượt trước chưa xong
  running = true;
  try {
    await expireUnpaidTickets();
    await releaseExpiredHolds();
  } catch (e) {
    console.error('Lỗi khi tự động hủy vé / nhả ghế quá hạn:', e.message);
  } finally {
    running = false;
  }
}

function startTicketExpiryJob() {
  // Chạy ngay 1 lần khi khởi động server, sau đó lặp lại theo chu kỳ
  expirePendingTickets();
  setInterval(expirePendingTickets, CHECK_INTERVAL_MS);
  console.log(`✔ Đã bật tự động nhả ghế & hủy vé quá ${HOLD_MINUTES} phút chưa hoàn tất thanh toán (kiểm tra mỗi phút)`);
}

module.exports = { startTicketExpiryJob, expirePendingTickets };

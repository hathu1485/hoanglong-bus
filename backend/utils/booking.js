// ===== Quy tắc giữ ghế / hủy vé dùng chung (theo tài liệu thiết kế QLDA_CNTT, mục 2.4 và 2.7.4) =====
const { withTransaction, dbAll, dbRun } = require('../db');
const { notifyTicketCancelled } = require('./mailer');

// Thời hạn giữ ghế và thanh toán: 10 phút (UC09 / UC10 / UC11 / UC24)
const HOLD_MINUTES = 10;

// Lý do hủy do hệ thống tự ghi nhận (lý do do khách nhập là văn bản tự do)
const REASON = { HOLD_EXPIRED: 'hold_expired', TRIP_CANCELLED: 'trip_cancelled' };

function parseSeatCodes(raw, ticketId) {
  try { return JSON.parse(raw); } catch (e) { console.error('Dữ liệu ghế không hợp lệ cho vé', ticketId); return []; }
}

// Hủy vé trong MỘT transaction đã mở sẵn (tx): vé -> "Đã hủy", ghế -> "Trống".
// Nếu vé đã thanh toán — hoặc khách đã báo chuyển tiền và đang chờ Admin đối chiếu ("Chờ xác nhận") — thì phát sinh
// yêu cầu hoàn tiền "Chờ xác nhận" để Admin kiểm tra và xử lý, tránh mất tiền của khách đã chuyển khoản (huyVe(), UC13/UC21).
// Chuyển trạng thái nguyên tử: chỉ lần xử lý đầu tiên thành công (tránh trả ghế 2 lần).
// onlyIfExpired=true: chỉ hủy nếu vé vẫn chưa thanh toán và đã quá hạn giữ chỗ (UC24 - Luồng phụ 1, 2).
async function cancelTicketTx(tx, ticket, reason, { onlyIfExpired = false } = {}) {
  const guard = onlyIfExpired
    ? ` AND payment_status IN ('unpaid','failed') AND payment_deadline IS NOT NULL AND payment_deadline <= NOW()`
    : '';
  const r = await tx.run(
    `UPDATE tickets
     SET ticket_status='cancelled', cancel_reason=?, payment_deadline=NULL, cancelled_at=NOW(),
         refund_status = CASE WHEN payment_status IN ('paid','pending') THEN 'pending' ELSE 'none' END,
         refund_requested_at = CASE WHEN payment_status IN ('paid','pending') THEN NOW() ELSE NULL END
     WHERE id=? AND ticket_status='confirmed'${guard}`, [reason || null, ticket.id]);
  if (r.changes === 0) return false;
  const seatCodes = parseSeatCodes(ticket.seat_codes, ticket.id);
  if (seatCodes.length > 0) {
    await tx.run(
      `UPDATE seats SET status='available', hold_expires_at=NULL, hold_token=NULL
       WHERE trip_id = ? AND seat_code = ANY(?::text[]) AND status IN ('held','booked')`, [ticket.trip_id, seatCodes]);
  }
  return true;
}

// UC24 (bước 2-3): hủy các vé CHƯA hoàn tất thanh toán trong thời hạn giữ chỗ (vé "Chưa thanh toán" / "Thất bại"
// đã quá 10 phút), ghi lý do "Hết hạn giữ chỗ" và trả ghế về "Trống".
// Vé "Chờ xác nhận" KHÔNG bị xử lý: khi khách đã gửi giao dịch, hạn giữ ghế được tạm dừng cho đến khi Admin
// xác nhận / từ chối (tamDungHanGiu, mục 2.6.8).
// Trả về danh sách vé vừa bị hủy để nơi gọi gửi thông báo cho khách.
async function expireUnpaidTickets(tripId) {
  const params = tripId ? [tripId] : [];
  const rows = await dbAll(
    `SELECT * FROM tickets
     WHERE ticket_status='confirmed' AND payment_status IN ('unpaid','failed')
       AND payment_deadline IS NOT NULL AND payment_deadline <= NOW()
       ${tripId ? 'AND trip_id = ?' : ''}`, params);
  const cancelled = [];
  for (const t of rows) {
    const ok = await withTransaction((tx) => cancelTicketTx(tx, t, REASON.HOLD_EXPIRED, { onlyIfExpired: true }));
    if (!ok) continue;
    cancelled.push(t);
    console.log(`⏱ Đã tự động hủy vé ${t.ticket_code} (hết hạn giữ chỗ ${HOLD_MINUTES} phút, chưa hoàn tất thanh toán)`);
    // UC24 bước 4: thông báo cho khách (qua email nếu có cấu hình SMTP, nếu không thì ghi log console)
    notifyTicketCancelled({
      phone: t.passenger_phone, email: t.passenger_email, ticketCode: t.ticket_code,
      reasonText: `Hết hạn giữ chỗ: quá ${HOLD_MINUTES} phút kể từ lúc đặt vé mà chưa hoàn tất thanh toán, ghế đã được trả lại.`
    }).catch(() => {});
  }
  return cancelled;
}

// UC24 (bước 1): ghế "Đang giữ" hết hạn 10 phút -> "Trống" (nhaGheHetHan()).
// Ghế đang được tạm dừng hạn giữ (hold_expires_at IS NULL, chờ Admin xác nhận) không bị ảnh hưởng.
async function releaseExpiredHolds(tripId) {
  const params = tripId ? [tripId] : [];
  const r = await dbRun(
    `UPDATE seats SET status='available', hold_expires_at=NULL, hold_token=NULL
     WHERE status='held' AND hold_expires_at IS NOT NULL AND hold_expires_at < NOW()
       ${tripId ? 'AND trip_id = ?' : ''}`, params);
  return r.changes;
}

// Làm mới trạng thái giữ chỗ của một chuyến: hủy vé quá hạn trước (để không còn vé "treo" mà ghế đã nhả), rồi nhả ghế hết hạn
async function refreshTripHolds(tripId) {
  const cancelled = await expireUnpaidTickets(tripId);
  await releaseExpiredHolds(tripId);
  return cancelled;
}

module.exports = { HOLD_MINUTES, REASON, parseSeatCodes, cancelTicketTx, expireUnpaidTickets, releaseExpiredHolds, refreshTripHolds };

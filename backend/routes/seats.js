const express = require('express');
const { dbGet, dbAll, dbRun, withTransaction } = require('../db');
const { adminRequired, authOptional } = require('../middleware/auth');
const { nowVN } = require('../utils/time');
const { HOLD_MINUTES, refreshTripHolds } = require('../utils/booking');

const router = express.Router();

class SeatError extends Error {}

// Sơ đồ ghế của 1 chuyến (UC25). Ghế có trạng thái: available (Trống), held (Đang giữ), booked (Đã đặt), locked (Khóa).
// Nếu client gửi ?token=... thì các ghế do chính client đó đang giữ được đánh dấu mine=true
// (token KHÔNG bao giờ được trả ra ngoài để người khác không mạo danh chủ ghế).
router.get('/trip/:tripId', async (req, res, next) => {
  try {
    await refreshTripHolds(req.params.tripId);
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const seats = await dbAll(
      `SELECT id, trip_id, seat_code, floor, status, hold_expires_at,
              (status = 'held' AND hold_token IS NOT NULL AND hold_token = ?) AS mine
       FROM seats WHERE trip_id = ? ORDER BY floor, seat_code`, [token, req.params.tripId]);
    res.json(seats);
  } catch (e) { next(e); }
});

// Giữ ghế tạm thời 10 phút ngay khi khách chọn ghế (UC09 bước 4, giuGhe()).
// Dùng MỘT câu UPDATE có điều kiện để việc "kiểm tra + giữ" là nguyên tử: nếu 2 khách cùng bấm 1 ghế cùng lúc,
// chỉ 1 người giữ được. Cùng một token (cùng một khách) giữ lại ghế của mình thì được gia hạn lại 10 phút.
// Nếu có ghế không khả dụng thì KHÔNG giữ ghế nào trong lượt chọn đó (Luồng phụ 1).
router.post('/trip/:tripId/hold', authOptional, async (req, res, next) => {
  try {
    const { seat_codes, token } = req.body;
    if (!Array.isArray(seat_codes) || seat_codes.length === 0) {
      return res.status(400).json({ error: 'Vui lòng chọn ít nhất 1 ghế' });
    }
    if (typeof token !== 'string' || token.length < 8 || token.length > 100) {
      return res.status(400).json({ error: 'Thiếu mã phiên giữ ghế (token)' });
    }
    const codes = [...new Set(seat_codes.map(String))];
    const tripId = req.params.tripId;

    const trip = await dbGet('SELECT id, status, departure_time FROM trips WHERE id = ?', [tripId]);
    if (!trip) return res.status(404).json({ error: 'Chuyến không tồn tại' });
    if (trip.status === 'cancelled') return res.status(400).json({ error: 'Chuyến đã bị hủy' });
    if (trip.status !== 'scheduled' || trip.departure_time <= nowVN()) {
      return res.status(400).json({ error: 'Chuyến này đã khởi hành, không thể đặt vé' });
    }

    await refreshTripHolds(tripId);

    try {
      await withTransaction(async (tx) => {
        const r = await tx.run(
          `UPDATE seats SET status='held', hold_expires_at = NOW() + interval '${HOLD_MINUTES} minutes', hold_token = ?
           WHERE trip_id = ? AND seat_code = ANY(?::text[])
             AND (status = 'available' OR (status = 'held' AND hold_token IS NOT NULL AND hold_token = ?))`,
          [token, tripId, codes, token]
        );
        if (r.changes !== codes.length) {
          // Xác định cụ thể ghế nào gặp vấn đề để báo lỗi rõ ràng, rồi hủy toàn bộ giao dịch (không giữ ghế nào)
          const rows = await tx.all(`SELECT seat_code, status FROM seats WHERE trip_id = ? AND seat_code = ANY(?::text[])`, [tripId, codes]);
          const found = new Map(rows.map(x => [x.seat_code, x.status]));
          for (const code of codes) {
            if (!found.has(code)) throw new SeatError(`Ghế ${code} không tồn tại`);
          }
          const bad = codes.find(c => found.get(c) !== 'available') || codes[0];
          throw new SeatError(found.get(bad) === 'locked'
            ? `Ghế ${bad} đang bị khóa`
            : `Ghế ${bad} đã được đặt hoặc đang được giữ`);
        }
      });
      res.json({ success: true, message: `Đã giữ ghế trong ${HOLD_MINUTES} phút`, held_until_minutes: HOLD_MINUTES });
    } catch (e) {
      if (e instanceof SeatError) return res.status(409).json({ error: e.message });
      throw e;
    }
  } catch (e) { next(e); }
});

// Nhả ghế khi khách bỏ chọn (UC09 Luồng phụ 2, nhaGhe()) — chỉ nhả được ghế do chính token đó đang giữ
router.post('/trip/:tripId/release', authOptional, async (req, res, next) => {
  try {
    const { seat_codes, token } = req.body;
    if (!Array.isArray(seat_codes)) return res.status(400).json({ error: 'seat_codes không hợp lệ' });
    if (seat_codes.length > 0 && typeof token === 'string' && token) {
      await dbRun(`UPDATE seats SET status='available', hold_expires_at=NULL, hold_token=NULL
        WHERE trip_id = ? AND seat_code = ANY(?::text[]) AND status='held' AND hold_token = ?`,
        [req.params.tripId, seat_codes.map(String), token]);
    }
    res.json({ success: true });
  } catch (e) { next(e); }
});

// Admin: khóa / mở khóa ghế (ghế hỏng, ghế bán tại quầy...) — UC39
router.post('/trip/:tripId/lock', adminRequired, async (req, res, next) => {
  try {
    const { seat_codes, lock } = req.body;
    if (!Array.isArray(seat_codes)) return res.status(400).json({ error: 'seat_codes không hợp lệ' });
    const newStatus = lock ? 'locked' : 'available';
    if (seat_codes.length > 0) {
      await dbRun(`UPDATE seats SET status=?, hold_expires_at=NULL, hold_token=NULL
        WHERE trip_id = ? AND seat_code = ANY(?::text[]) AND status IN ('available','locked')`, [newStatus, req.params.tripId, seat_codes]);
    }
    res.json({ success: true });
  } catch (e) { next(e); }
});

module.exports = router;

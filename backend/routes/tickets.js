const express = require('express');
const { v4: uuid } = require('uuid');
const { dbGet, dbAll, dbRun, withTransaction } = require('../db');
const { adminRequired, authRequired, authOptional } = require('../middleware/auth');
const { nowVN } = require('../utils/time');
const { HOLD_MINUTES, REASON, parseSeatCodes, cancelTicketTx, refreshTripHolds } = require('../utils/booking');

const router = express.Router();

// Lỗi nghiệp vụ có thể báo thẳng cho người dùng (khác với lỗi hệ thống bất ngờ)
class BookingError extends Error {}

function genTicketCode() {
  const rand = Math.random().toString(36).substring(2, 7).toUpperCase();
  return `HL${Date.now().toString().slice(-6)}${rand}`;
}

// server_time: để trình duyệt tính đồng hồ đếm ngược theo giờ máy chủ (không phụ thuộc đồng hồ máy khách)
const TICKET_JOIN = `
  SELECT tk.*, NOW() AS server_time,
    t.departure_time, t.arrival_time, t.price AS trip_price, t.status AS trip_status,
    r.origin, r.destination, v.plate_number, v.vehicle_type
  FROM tickets tk
  JOIN trips t ON t.id = tk.trip_id
  JOIN routes r ON r.id = t.route_id
  JOIN vehicles v ON v.id = t.vehicle_id
`;

// Tài khoản ngân hàng của khách (để nhà xe hoàn tiền khi hủy vé). Trả về null nếu không nhập; ném lỗi nếu nhập thiếu/sai.
function parseRefundAccount(body) {
  const bank = String(body.refund_bank_name || '').trim();
  const account = String(body.refund_bank_account || '').replace(/[\s.\-]/g, '');
  const holder = String(body.refund_account_holder || '').trim();
  if (!bank && !account && !holder) return null;
  if (!bank || !account || !holder) throw new BookingError('Vui lòng nhập đủ ngân hàng, số tài khoản và tên chủ tài khoản (hoặc để trống cả ba ô)');
  if (bank.length > 60) throw new BookingError('Tên ngân hàng quá dài');
  if (!/^\d{6,20}$/.test(account)) throw new BookingError('Số tài khoản không hợp lệ (chỉ gồm 6–20 chữ số)');
  if (holder.length < 2 || holder.length > 100) throw new BookingError('Tên chủ tài khoản không hợp lệ');
  return { bank, account, holder: holder.toUpperCase() };
}

function parseTicket(t) {
  return { ...t, seat_codes: parseSeatCodes(t.seat_codes, t.id) };
}

async function findTicket(idOrCode) {
  return dbGet('SELECT * FROM tickets WHERE id = ? OR ticket_code = ?', [idOrCode, idOrCode]);
}

async function loadTicketView(id) {
  return parseTicket(await dbGet(TICKET_JOIN + ' WHERE tk.id = ?', [id]));
}

const normPhone = (p) => String(p || '').replace(/\D/g, '');

// BR11 — Ai được phép xem / thanh toán / hủy vé:
//  - Admin: mọi vé
//  - Khách đã đăng nhập: vé do chính tài khoản đó đặt
//  - Khách không đăng nhập (hoặc bất kỳ ai): phải nhập ĐÚNG mã vé VÀ số điện thoại đặt vé
function canManageTicket(req, ticket) {
  if (req.user && req.user.role === 'admin') return true;
  if (req.user && ticket.user_id && req.user.id === ticket.user_id) return true;
  const phone = (req.body && req.body.phone) || (req.query && req.query.phone);
  return !!phone && normPhone(phone) === normPhone(ticket.passenger_phone);
}

// Múi giờ Việt Nam để lọc theo "ngày đặt vé" đúng theo ngày địa phương (thay vì ngày UTC của máy chủ)
const VN_DATE = (col) => `(${col} AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;

// ===== UC19: Admin xem, tìm kiếm, lọc danh sách vé =====
router.get('/', adminRequired, async (req, res, next) => {
  try {
    const { status, payment_status, refund_status, q, from, to, trip_id } = req.query;
    let sql = TICKET_JOIN + ' WHERE 1=1 ';
    const params = [];
    if (status) { sql += ' AND tk.ticket_status = ? '; params.push(status); }
    if (payment_status) { sql += ' AND tk.payment_status = ? '; params.push(payment_status); }
    if (refund_status) { sql += ' AND tk.refund_status = ? '; params.push(refund_status); }
    if (trip_id) { sql += ' AND tk.trip_id = ? '; params.push(trip_id); }
    if (from) { sql += ` AND ${VN_DATE('tk.created_at')} >= ?::date `; params.push(from); }
    if (to) { sql += ` AND ${VN_DATE('tk.created_at')} <= ?::date `; params.push(to); }
    if (q) { sql += ' AND (tk.ticket_code ILIKE ? OR tk.passenger_name ILIKE ? OR tk.passenger_phone ILIKE ?) '; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    sql += ' ORDER BY tk.created_at DESC';
    res.json((await dbAll(sql, params)).map(parseTicket));
  } catch (e) { next(e); }
});

// ===== UC12 / UC32: Khách đã đăng nhập xem vé và lịch sử đặt vé của mình =====
router.get('/mine', authRequired, async (req, res, next) => {
  try {
    const rows = await dbAll(TICKET_JOIN + ' WHERE tk.user_id = ? ORDER BY tk.created_at DESC', [req.user.id]);
    res.json(rows.map(parseTicket));
  } catch (e) { next(e); }
});

// ===== UC12: Khách KHÔNG đăng nhập tra cứu vé bằng mã vé + số điện thoại đặt vé (traCuuVe) =====
// Cố tình trả về cùng một thông báo cho "sai mã" và "sai SĐT" để không dò được mã vé.
router.post('/lookup', async (req, res, next) => {
  try {
    const code = String(req.body.ticket_code || '').trim().toUpperCase();
    const phone = req.body.phone;
    if (!code || !phone) return res.status(400).json({ error: 'Vui lòng nhập mã vé và số điện thoại đặt vé' });
    const row = await dbGet(TICKET_JOIN + ' WHERE tk.ticket_code = ?', [code]);
    if (!row || normPhone(row.passenger_phone) !== normPhone(phone)) {
      return res.status(404).json({ error: 'Không tìm thấy vé khớp với mã vé và số điện thoại đã nhập' });
    }
    res.json(parseTicket(row));
  } catch (e) { next(e); }
});

// Chi tiết 1 vé (UC31) — cần là chủ vé / Admin / hoặc cung cấp đúng ?phone=
router.get('/:id', authOptional, async (req, res, next) => {
  try {
    const ticket = await findTicket(req.params.id);
    if (!ticket || !canManageTicket(req, ticket)) return res.status(404).json({ error: 'Không tìm thấy vé' });
    res.json(await loadTicketView(ticket.id));
  } catch (e) { next(e); }
});

const ALLOWED_PAYMENT_METHODS = ['cash', 'bank_transfer', 'e_wallet'];
const PHONE_RE = /^(0|\+?84)\d{8,10}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ===== UC10: Đặt vé (không yêu cầu đăng nhập) =====
// Khách đã chọn ghế ở UC09 (ghế đang được giữ theo token). Vé được tạo ở trạng thái "Chưa thanh toán";
// các ghế TIẾP TỤC ở trạng thái "Đang giữ" (KHÔNG chuyển sang "Đã đặt") và được gia hạn đủ 10 phút để thanh toán.
// Ghế chỉ chuyển "Đã đặt" khi Admin xác nhận thanh toán (UC20). Phương thức thanh toán được chọn ở bước UC11.
router.post('/', authOptional, async (req, res, next) => {
  try {
    const { trip_id, seat_codes, passenger_name, passenger_phone, passenger_email, pickup_point, dropoff_point, payment_method, hold_token } = req.body;
    if (!trip_id || !Array.isArray(seat_codes) || seat_codes.length === 0 || !passenger_name || !passenger_phone) {
      return res.status(400).json({ error: 'Thiếu thông tin bắt buộc (chuyến, ghế, họ tên, SĐT)' });
    }
    const name = String(passenger_name).trim();
    const phone = String(passenger_phone).replace(/[\s.\-]/g, '');
    if (name.length < 2 || name.length > 100) return res.status(400).json({ error: 'Họ tên không hợp lệ' });
    if (!PHONE_RE.test(phone)) return res.status(400).json({ error: 'Số điện thoại không hợp lệ' });
    const email = passenger_email ? String(passenger_email).trim() : '';
    if (email && (email.length > 100 || !EMAIL_RE.test(email))) return res.status(400).json({ error: 'Email không hợp lệ' });
    let refundAcc = null;
    try { refundAcc = parseRefundAccount(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
    const method = payment_method || 'cash';
    if (!ALLOWED_PAYMENT_METHODS.includes(method)) {
      return res.status(400).json({ error: 'Phương thức thanh toán không hợp lệ' });
    }

    const codes = [...new Set(seat_codes.map(String))];
    const trip = await dbGet(`SELECT t.*, r.origin, r.destination FROM trips t JOIN routes r ON r.id = t.route_id WHERE t.id = ?`, [trip_id]);
    if (!trip) return res.status(404).json({ error: 'Chuyến không tồn tại' });
    if (trip.status === 'cancelled') return res.status(400).json({ error: 'Chuyến đã bị hủy' });
    if (trip.status !== 'scheduled' || trip.departure_time <= nowVN()) return res.status(400).json({ error: 'Chuyến này đã khởi hành, không thể đặt vé' });

    // Nhả ghế / hủy vé đã quá hạn trước khi kiểm tra, để ghế hết hạn của người khác có thể được đặt
    await refreshTripHolds(trip_id);

    const id = uuid();
    const ticket_code = genTicketCode();
    const total_price = trip.price * codes.length; // tinhTongTien(): giá vé × số ghế

    try {
      await withTransaction(async (tx) => {
        // "Kiểm tra ghế còn được giữ cho khách hàng" + gia hạn giữ đủ 10 phút: MỘT câu UPDATE nguyên tử.
        // Ghế phải đang trống, hoặc đang được CHÍNH khách này giữ (đúng token). Ghế người khác đang giữ thì từ chối.
        const r = await tx.run(
          `UPDATE seats SET status='held', hold_expires_at = NOW() + interval '${HOLD_MINUTES} minutes', hold_token = NULL
           WHERE trip_id = ? AND seat_code = ANY(?::text[])
             AND (status = 'available' OR (status = 'held' AND hold_token IS NOT NULL AND hold_token = ?))`,
          [trip_id, codes, typeof hold_token === 'string' ? hold_token : '']
        );
        if (r.changes !== codes.length) {
          const rows = await tx.all(`SELECT seat_code, status FROM seats WHERE trip_id = ? AND seat_code = ANY(?::text[])`, [trip_id, codes]);
          const found = new Map(rows.map(x => [x.seat_code, x.status]));
          for (const code of codes) {
            if (!found.has(code)) throw new BookingError(`Ghế ${code} không tồn tại`);
          }
          const bad = codes.find(c => found.get(c) !== 'available') || codes[0];
          throw new BookingError(`Ghế ${bad} không còn khả dụng (hết hạn giữ chỗ hoặc đã có người đặt). Vui lòng chọn lại ghế.`);
        }
        await tx.run(
          `INSERT INTO tickets
            (id, ticket_code, trip_id, user_id, passenger_name, passenger_phone, passenger_email, pickup_point, dropoff_point,
             seat_codes, total_price, payment_method, payment_status, ticket_status, payment_deadline,
             refund_bank_name, refund_bank_account, refund_account_holder)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'unpaid', 'confirmed', NOW() + interval '${HOLD_MINUTES} minutes', ?,?,?)`,
          [id, ticket_code, trip_id, req.user ? req.user.id : null, name, phone, email || null,
            String(pickup_point || trip.origin).slice(0, 100), String(dropoff_point || trip.destination).slice(0, 100),
            JSON.stringify(codes), total_price, method,
            refundAcc ? refundAcc.bank : null, refundAcc ? refundAcc.account : null, refundAcc ? refundAcc.holder : null]
        );
      });
    } catch (e) {
      if (e instanceof BookingError) return res.status(409).json({ error: e.message });
      throw e;
    }

    res.status(201).json(await loadTicketView(id));
  } catch (e) { next(e); }
});

// ===== UC11: Khách báo "Tôi đã thanh toán" (guiXacNhanThanhToan) =====
// Chọn phương thức thanh toán + gửi giao dịch. KHÔNG phải thanh toán thành công: vé chuyển "Chờ xác nhận" và
// hạn giữ ghế được TẠM DỪNG (ghế vẫn "Đang giữ", không hết hạn trong thời gian chờ Admin) — tamDungHanGiu().
// Dùng được cho cả 3 phương thức; với tiền mặt, khách báo đã trả tại quầy / trên xe để Admin đối chiếu.
router.post('/:id/submit-payment', authOptional, async (req, res, next) => {
  try {
    let ticket = await findTicket(req.params.id);
    if (!ticket || !canManageTicket(req, ticket)) return res.status(404).json({ error: 'Không tìm thấy vé hoặc bạn không có quyền thao tác với vé này' });

    const method = req.body.payment_method || ticket.payment_method || 'cash';
    if (!ALLOWED_PAYMENT_METHODS.includes(method)) return res.status(400).json({ error: 'Phương thức thanh toán không hợp lệ' });

    // Cập nhật trạng thái hết hạn trước: nếu vé vừa quá 10 phút thì đã bị hủy
    await refreshTripHolds(ticket.trip_id);
    ticket = await findTicket(ticket.id);
    if (ticket.ticket_status === 'cancelled') {
      return res.status(400).json({ error: ticket.cancel_reason === REASON.HOLD_EXPIRED
        ? 'Vé đã bị hủy do hết hạn giữ chỗ 10 phút. Vui lòng đặt vé mới.' : 'Vé đã bị hủy' });
    }

    const ok = await withTransaction(async (tx) => {
      const r = await tx.run(
        `UPDATE tickets SET payment_status='pending', payment_method=?, payment_deadline=NULL, payment_submitted_at=NOW()
         WHERE id=? AND ticket_status='confirmed' AND payment_status IN ('unpaid','failed')`, [method, ticket.id]);
      if (r.changes === 0) return false;
      await tx.run(
        `UPDATE seats SET hold_expires_at=NULL
         WHERE trip_id = ? AND seat_code = ANY(?::text[]) AND status='held'`, [ticket.trip_id, parseSeatCodes(ticket.seat_codes, ticket.id)]);
      return true;
    });
    if (!ok) return res.status(400).json({ error: 'Vé này không ở trạng thái chờ thanh toán' });
    res.json(await loadTicketView(ticket.id));
  } catch (e) { next(e); }
});

// ===== UC20: Admin XÁC NHẬN thanh toán (xacNhanThanhToan) =====
// Áp dụng cho vé "Chờ xác nhận", hoặc vé "Chưa thanh toán" thu tiền mặt tại quầy / trên xe.
// Kết quả: vé "Đã thanh toán" (vé điện tử có hiệu lực — BR06) và ghế chuyển "Đã đặt".
router.post('/:id/confirm-payment', adminRequired, async (req, res, next) => {
  try {
    let ticket = await findTicket(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Không tìm thấy vé' });
    await refreshTripHolds(ticket.trip_id);
    ticket = await findTicket(ticket.id);
    if (ticket.ticket_status === 'cancelled') {
      return res.status(400).json({ error: 'Vé đã bị hủy (kể cả hủy tự động), ghế đã trả lại nên không thể xác nhận thanh toán. Nếu đã nhận tiền, vui lòng hoàn tiền cho khách.' });
    }
    const seatCodes = parseSeatCodes(ticket.seat_codes, ticket.id);
    const ok = await withTransaction(async (tx) => {
      const r = await tx.run(
        `UPDATE tickets SET payment_status='paid', payment_deadline=NULL, payment_confirmed_at=NOW(), payment_confirmed_by=?
         WHERE id=? AND ticket_status='confirmed'
           AND (payment_status='pending' OR (payment_status='unpaid' AND payment_method='cash'))`, [req.user.id, ticket.id]);
      if (r.changes === 0) return false;
      const s = await tx.run(
        `UPDATE seats SET status='booked', hold_expires_at=NULL, hold_token=NULL
         WHERE trip_id = ? AND seat_code = ANY(?::text[]) AND status='held'`, [ticket.trip_id, seatCodes]);
      if (s.changes !== seatCodes.length) throw new BookingError('Ghế của vé không còn ở trạng thái đang giữ, không thể xác nhận');
      return true;
    });
    if (!ok) return res.status(400).json({ error: 'Vé này không ở trạng thái có thể xác nhận thanh toán (chỉ vé "Chờ xác nhận" hoặc vé tiền mặt chưa thanh toán)' });
    res.json(await loadTicketView(ticket.id));
  } catch (e) {
    if (e instanceof BookingError) return res.status(409).json({ error: e.message });
    next(e);
  }
});

// ===== UC35: Admin TỪ CHỐI thanh toán — giao dịch không khớp / không hợp lệ =====
// Vé chuyển "Thất bại"; khách có thể gửi lại thông tin giao dịch (UC11 Luồng phụ 3). Để khách kịp gửi lại,
// hạn giữ ghế được gia hạn thêm 10 phút (giaHanGiu); quá hạn mà không gửi lại thì vé bị hủy tự động (UC24).
router.post('/:id/reject-payment', adminRequired, async (req, res, next) => {
  try {
    const ticket = await findTicket(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Không tìm thấy vé' });
    const ok = await withTransaction(async (tx) => {
      const r = await tx.run(
        `UPDATE tickets SET payment_status='failed', payment_deadline = NOW() + interval '${HOLD_MINUTES} minutes',
           payment_rejected_at=NOW(), payment_confirmed_by=?
         WHERE id=? AND ticket_status='confirmed' AND payment_status='pending'`, [req.user.id, ticket.id]);
      if (r.changes === 0) return false;
      await tx.run(
        `UPDATE seats SET hold_expires_at = NOW() + interval '${HOLD_MINUTES} minutes'
         WHERE trip_id = ? AND seat_code = ANY(?::text[]) AND status='held'`, [ticket.trip_id, parseSeatCodes(ticket.seat_codes, ticket.id)]);
      return true;
    });
    if (!ok) return res.status(400).json({ error: 'Vé này không có giao dịch nào đang chờ xác nhận' });
    res.json(await loadTicketView(ticket.id));
  } catch (e) { next(e); }
});

// ===== UC13 / UC21: Hủy vé (huyVe) — khách (chính chủ hoặc đúng mã vé + SĐT) hoặc Admin =====
// Vé -> "Đã hủy", ghế -> "Trống". Vé đã thanh toán thì phát sinh yêu cầu hoàn tiền "Chờ xác nhận" để Admin xử lý (UC21);
// vé chưa thanh toán thì chỉ hủy và trả ghế. Khách chỉ hủy được vé của chuyến CHƯA khởi hành.
router.post('/:id/cancel', authOptional, async (req, res, next) => {
  try {
    const ticket = await findTicket(req.params.id);
    if (!ticket || !canManageTicket(req, ticket)) return res.status(404).json({ error: 'Không tìm thấy vé hoặc bạn không có quyền hủy vé này' });
    if (ticket.ticket_status === 'cancelled') return res.status(400).json({ error: 'Vé đã bị hủy trước đó' });

    const isAdmin = req.user && req.user.role === 'admin';
    if (!isAdmin) {
      const trip = await dbGet('SELECT status, departure_time FROM trips WHERE id = ?', [ticket.trip_id]);
      if (trip && (trip.status !== 'scheduled' || trip.departure_time <= nowVN())) {
        return res.status(400).json({ error: 'Chuyến đã khởi hành, không thể hủy vé' });
      }
    }

    // lyDoHuy: lý do do khách nhập (tối đa 255 ký tự)
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 255) : '';

    // Vé đã thanh toán / đang chờ xác nhận: cần tài khoản ngân hàng của khách để nhà xe hoàn tiền (nhập lúc đặt vé hoặc lúc hủy)
    let acc = null;
    try { acc = parseRefundAccount(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
    const hasAcc = acc || (ticket.refund_bank_account && ticket.refund_bank_name);
    if (!isAdmin && ['paid', 'pending'].includes(ticket.payment_status) && !hasAcc) {
      return res.status(400).json({ error: 'Vui lòng nhập ngân hàng, số tài khoản và tên chủ tài khoản để nhà xe hoàn tiền cho bạn' });
    }
    if (acc) await dbRun('UPDATE tickets SET refund_bank_name=?, refund_bank_account=?, refund_account_holder=? WHERE id=?', [acc.bank, acc.account, acc.holder, ticket.id]);
    const done = await withTransaction((tx) => cancelTicketTx(tx, ticket, reason || null));
    if (!done) return res.status(400).json({ error: 'Vé đã bị hủy trước đó' });
    res.json(await loadTicketView(ticket.id));
  } catch (e) { next(e); }
});

// ===== UC36: Admin xác nhận đã hoàn tiền (hoàn tiền thực hiện ngoài hệ thống) =====
router.post('/:id/confirm-refund', adminRequired, async (req, res, next) => {
  try {
    const ticket = await findTicket(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Không tìm thấy vé' });
    const r = await dbRun(`UPDATE tickets SET refund_status='refunded', payment_status='refunded', refund_processed_at=NOW(), refund_processed_by=? WHERE id=? AND refund_status='pending'`, [req.user.id, ticket.id]);
    if (r.changes === 0) return res.status(400).json({ error: 'Vé này không có yêu cầu hoàn tiền đang chờ xử lý' });
    res.json(await loadTicketView(ticket.id));
  } catch (e) { next(e); }
});

// ===== UC37: Admin từ chối yêu cầu hoàn tiền (ví dụ hủy trễ so với chính sách) =====
router.post('/:id/reject-refund', adminRequired, async (req, res, next) => {
  try {
    const ticket = await findTicket(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Không tìm thấy vé' });
    const r = await dbRun(`UPDATE tickets SET refund_status='rejected', refund_processed_at=NOW(), refund_processed_by=? WHERE id=? AND refund_status='pending'`, [req.user.id, ticket.id]);
    if (r.changes === 0) return res.status(400).json({ error: 'Vé này không có yêu cầu hoàn tiền đang chờ xử lý' });
    res.json(await loadTicketView(ticket.id));
  } catch (e) { next(e); }
});

module.exports = router;

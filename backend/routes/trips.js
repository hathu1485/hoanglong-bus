const express = require('express');
const { v4: uuid } = require('uuid');
const { dbGet, dbAll, dbRun, withTransaction } = require('../db');
const { adminRequired } = require('../middleware/auth');
const { nowVN, normalizeLocal, addMinutesLocal } = require('../utils/time');
const { REASON, cancelTicketTx } = require('../utils/booking');
const { notifyTicketCancelled } = require('../utils/mailer');

const router = express.Router();

// Một truy vấn duy nhất lấy cả thông tin chuyến lẫn số lượng ghế (thay vì 4 truy vấn COUNT cho mỗi chuyến),
// giúp danh sách chuyến vẫn nhanh dù cơ sở dữ liệu đặt ở xa (cloud).
// Ghế "đang giữ" nhưng đã hết hạn giữ (hold_expires_at < NOW()) được tính là còn trống.
// Ghế đang giữ mà hold_expires_at IS NULL là ghế được TẠM DỪNG hạn giữ trong lúc chờ Admin xác nhận thanh toán -> vẫn tính là đã có người giữ.
const TRIP_JOIN = `
  SELECT t.*,
    r.origin, r.destination, r.stops, r.distance_km, r.duration_minutes, r.status AS route_status,
    v.plate_number, v.vehicle_type, v.total_seats, v.floors, v.amenities, v.status AS vehicle_status,
    d.full_name AS driver_name,
    COALESCE(sc.seats_total, 0) AS seats_total,
    COALESCE(sc.seats_booked, 0) AS seats_booked,
    COALESCE(sc.seats_held, 0) AS seats_held,
    COALESCE(sc.seats_locked, 0) AS seats_locked
  FROM trips t
  JOIN routes r ON r.id = t.route_id
  JOIN vehicles v ON v.id = t.vehicle_id
  LEFT JOIN drivers d ON d.id = t.driver_id
  LEFT JOIN (
    SELECT trip_id,
      COUNT(*)::int AS seats_total,
      (COUNT(*) FILTER (WHERE status = 'booked'))::int AS seats_booked,
      (COUNT(*) FILTER (WHERE status = 'held' AND (hold_expires_at IS NULL OR hold_expires_at >= NOW())))::int AS seats_held,
      (COUNT(*) FILTER (WHERE status = 'locked'))::int AS seats_locked
    FROM seats GROUP BY trip_id
  ) sc ON sc.trip_id = t.id
`;

// Parse JSON an toàn — nếu dữ liệu cũ/lỗi định dạng thì trả về giá trị mặc định thay vì làm sập cả API
function safeJsonParse(str, fallback) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch (e) {
    console.error('Dữ liệu JSON không hợp lệ, dùng giá trị mặc định:', str);
    return fallback;
  }
}

function withSeatCounts(trip) {
  return {
    ...trip,
    stops: safeJsonParse(trip.stops, []),
    seats_available: trip.seats_total - trip.seats_booked - trip.seats_held - trip.seats_locked
  };
}

// Public: search trips
router.get('/', async (req, res, next) => {
  try {
    const { origin, destination, date, from, to, status, upcoming, route_id } = req.query;
    // UC07 bước 2 / Luồng phụ 1: kiểm tra dữ liệu tìm kiếm
    if (origin && destination && origin.trim().toLowerCase() === destination.trim().toLowerCase()) {
      return res.status(400).json({ error: 'Điểm đi và điểm đến không được trùng nhau' });
    }
    const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
    for (const d of [date, from, to]) {
      if (d && (!DATE_RE.test(d) || Number.isNaN(new Date(d + 'T00:00:00Z').getTime()))) {
        return res.status(400).json({ error: 'Ngày khởi hành không hợp lệ' });
      }
    }
    if (from && to && from > to) return res.status(400).json({ error: 'Khoảng ngày không hợp lệ (ngày bắt đầu sau ngày kết thúc)' });
    let sql = TRIP_JOIN + ' WHERE 1=1 ';
    const params = [];
    if (origin) { sql += ' AND r.origin ILIKE ? '; params.push(`%${origin}%`); }
    if (destination) { sql += ' AND r.destination ILIKE ? '; params.push(`%${destination}%`); }
    // departure_time lưu dạng chuỗi ISO "YYYY-MM-DDTHH:mm:ss" nên 10 ký tự đầu chính là ngày
    if (date) { sql += ' AND LEFT(t.departure_time, 10) = ? '; params.push(date); }
    if (from) { sql += ' AND LEFT(t.departure_time, 10) >= ? '; params.push(from); }
    if (to) { sql += ' AND LEFT(t.departure_time, 10) <= ? '; params.push(to); }
    if (status) { sql += ' AND t.status = ? '; params.push(status); }
    if (route_id) { sql += ' AND t.route_id = ? '; params.push(route_id); }
    // upcoming=1: chỉ lấy chuyến chưa khởi hành (dùng cho trang đặt vé của khách)
    // Khách chỉ thấy chuyến thuộc tuyến còn hoạt động (tuyến "Ngừng hoạt động" bị xóa mềm theo BR09 thì ẩn khỏi tìm kiếm)
    if (upcoming) { sql += " AND t.departure_time > ? AND r.status = 'active' "; params.push(nowVN()); }
    sql += ' ORDER BY t.departure_time ASC';
    const rows = await dbAll(sql, params);
    res.json(rows.map(withSeatCounts));
  } catch (e) { next(e); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const row = await dbGet(TRIP_JOIN + ' WHERE t.id = ?', [req.params.id]);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy chuyến' });
    res.json(withSeatCounts(row));
  } catch (e) { next(e); }
});

function generateSeatLayout(totalSeats, floors) {
  // Generates seat codes: floor 1 -> A1..An, floor 2 -> B1..Bn
  const codes = [];
  const perFloor = Math.ceil(totalSeats / floors);
  let remaining = totalSeats;
  for (let f = 1; f <= floors; f++) {
    const label = String.fromCharCode(64 + f); // A, B, C
    const count = Math.min(perFloor, remaining);
    for (let i = 1; i <= count; i++) {
      codes.push({ seat_code: `${label}${i}`, floor: f });
    }
    remaining -= count;
  }
  return codes;
}

const TURNAROUND_BUFFER_MINUTES = 60; // thời gian đệm để xe/tài xế quay vòng giữa 2 chuyến
const TRIP_STATUSES = ['scheduled', 'departed', 'completed', 'cancelled'];
// Vòng đời chuyến (R24): chỉ đi tiếp về phía trước, không quay ngược lại
const TRIP_TRANSITIONS = {
  scheduled: ['scheduled', 'departed', 'completed', 'cancelled'],
  departed: ['departed', 'completed', 'cancelled'],
  completed: ['completed'],
  cancelled: ['cancelled']
};
const TRIP_STATUS_VN = { scheduled: 'Đã lên lịch', departed: 'Đã khởi hành', completed: 'Đã hoàn thành', cancelled: 'Đã hủy' };

class ScheduleConflictError extends Error {}
// Khóa tư vấn toàn cục khi tạo/sửa lịch chuyến: hai Admin cùng xếp 1 xe/tài xế cùng lúc sẽ được xử lý lần lượt,
// nên việc "kiểm tra trùng lịch rồi mới ghi" (BR03) không bị chen ngang giữa hai bước.
const lockSchedule = (tx) => tx.run(`SELECT pg_advisory_xact_lock(hashtext('trip-schedule'))`);

// UC38 — Kiểm tra xe hoặc tài xế có bị trùng lịch với chuyến khác không (chỉ tính chuyến chưa hủy)
async function findScheduleConflict({ vehicle_id, driver_id, departure_time, duration_minutes, excludeTripId }, runner = { all: dbAll }) {
  const newStart = new Date(departure_time + 'Z').getTime();
  const newEnd = newStart + ((duration_minutes || 180) + TURNAROUND_BUFFER_MINUTES) * 60000;

  let sql = `
    SELECT t.id, t.departure_time, t.vehicle_id, t.driver_id, r.duration_minutes,
           v.plate_number, d.full_name AS driver_name
    FROM trips t
    JOIN routes r ON r.id = t.route_id
    JOIN vehicles v ON v.id = t.vehicle_id
    LEFT JOIN drivers d ON d.id = t.driver_id
    WHERE t.status != 'cancelled'
      AND t.id != ?
      AND (t.vehicle_id = ?`;
  const params = [excludeTripId || '', vehicle_id];
  if (driver_id) { sql += ' OR t.driver_id = ?'; params.push(driver_id); }
  sql += ')';

  const candidates = await runner.all(sql, params);

  for (const c of candidates) {
    const cStart = new Date(c.departure_time + 'Z').getTime();
    const cEnd = cStart + ((c.duration_minutes || 180) + TURNAROUND_BUFFER_MINUTES) * 60000;
    const overlap = newStart < cEnd && cStart < newEnd;
    if (!overlap) continue;
    if (c.vehicle_id === vehicle_id) {
      return `Xe ${c.plate_number} đã được phân công cho chuyến khác lúc ${c.departure_time.replace('T', ' ')} (trùng lịch)`;
    }
    if (driver_id && c.driver_id === driver_id) {
      return `Tài xế ${c.driver_name} đã được phân công cho chuyến khác lúc ${c.departure_time.replace('T', ' ')} (trùng lịch)`;
    }
  }
  return null;
}

// kiemTraTrangThai(): chỉ phân công xe "Đang hoạt động" và tài xế "Đang làm việc" (UC18 bước 3 / Luồng phụ 1)
function checkResourceReady({ route, vehicle, driver }) {
  if (route && route.status !== 'active') return 'Tuyến đã ngừng hoạt động, không thể tạo hoặc chuyển chuyến sang tuyến này';
  if (vehicle && vehicle.status !== 'active') {
    return `Xe ${vehicle.plate_number} đang ${vehicle.status === 'maintenance' ? 'bảo trì' : 'ngừng hoạt động'}, không thể phân công`;
  }
  if (driver && driver.status !== 'active') {
    return `Tài xế ${driver.full_name} đang ${driver.status === 'on_leave' ? 'nghỉ phép' : 'ngừng làm việc'}, không thể phân công`;
  }
  return null;
}

// Chèn nhiều ghế trong 1 câu lệnh duy nhất (nhanh hơn nhiều so với chèn từng ghế một khi DB ở xa)
async function insertSeats(tx, tripId, seatCodes) {
  if (seatCodes.length === 0) return;
  const placeholders = seatCodes.map(() => `(?,?,?,?, 'available')`).join(',');
  const params = seatCodes.flatMap(s => [uuid(), tripId, s.seat_code, s.floor]);
  await tx.run(`INSERT INTO seats (id, trip_id, seat_code, floor, status) VALUES ${placeholders}`, params);
}

// UC18: tạo chuyến — kiểm tra tuyến/xe/tài xế, kiểm tra trùng lịch, lưu với trạng thái "Đã lên lịch" và sinh sơ đồ ghế
router.post('/', adminRequired, async (req, res, next) => {
  try {
    const { route_id, vehicle_id, driver_id, arrival_time, price } = req.body;
    const departure_time = normalizeLocal(req.body.departure_time);
    if (!route_id || !vehicle_id || !req.body.departure_time || price == null || price === '') {
      return res.status(400).json({ error: 'Thiếu tuyến / xe / giờ khởi hành / giá vé' });
    }
    if (!departure_time) return res.status(400).json({ error: 'Giờ khởi hành không hợp lệ' });
    if (!(Number(price) >= 0)) return res.status(400).json({ error: 'Giá vé không hợp lệ' });

    const route = await dbGet('SELECT * FROM routes WHERE id = ?', [route_id]);
    const vehicle = await dbGet('SELECT * FROM vehicles WHERE id = ?', [vehicle_id]);
    const driver = driver_id ? await dbGet('SELECT * FROM drivers WHERE id = ?', [driver_id]) : null;
    if (!route) return res.status(404).json({ error: 'Tuyến không tồn tại' });
    if (!vehicle) return res.status(404).json({ error: 'Xe không tồn tại' });
    if (driver_id && !driver) return res.status(404).json({ error: 'Tài xế không tồn tại' });

    const notReady = checkResourceReady({ route, vehicle, driver });
    if (notReady) return res.status(409).json({ error: notReady });

    // gioDenDuKien: nếu Admin không nhập thì tự tính = giờ khởi hành + thời gian di chuyển dự kiến của tuyến
    const arrival = arrival_time ? normalizeLocal(arrival_time)
      : (route.duration_minutes ? addMinutesLocal(departure_time, route.duration_minutes) : null);

    const id = uuid();
    try {
      await withTransaction(async (tx) => {
        await lockSchedule(tx);
        const conflict = await findScheduleConflict({
          vehicle_id, driver_id, departure_time, duration_minutes: route.duration_minutes
        }, tx);
        if (conflict) throw new ScheduleConflictError(conflict);
        await tx.run(`INSERT INTO trips (id, route_id, vehicle_id, driver_id, departure_time, arrival_time, price, status)
          VALUES (?,?,?,?,?,?,?, 'scheduled')`,
          [id, route_id, vehicle_id, driver_id || null, departure_time, arrival, Number(price)]);
        await insertSeats(tx, id, generateSeatLayout(vehicle.total_seats, vehicle.floors || 1));
      });
    } catch (e) {
      if (e instanceof ScheduleConflictError) return res.status(409).json({ error: e.message });
      throw e;
    }

    res.status(201).json(withSeatCounts(await dbGet(TRIP_JOIN + ' WHERE t.id = ?', [id])));
  } catch (e) { next(e); }
});

// UC18 bước 5: sửa chuyến / cập nhật trạng thái chuyến
router.put('/:id', adminRequired, async (req, res, next) => {
  try {
    const existing = await dbGet('SELECT * FROM trips WHERE id = ?', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy chuyến' });
    const { route_id, vehicle_id, driver_id, arrival_time, price, status } = req.body;

    const finalVehicleId = vehicle_id ?? existing.vehicle_id;
    const finalDriverId = driver_id !== undefined ? (driver_id || null) : existing.driver_id;
    const finalRouteId = route_id ?? existing.route_id;
    const finalStatus = status ?? existing.status;
    const finalDeparture = req.body.departure_time !== undefined ? normalizeLocal(req.body.departure_time) : existing.departure_time;
    const finalPrice = price ?? existing.price;

    if (!finalDeparture) return res.status(400).json({ error: 'Giờ khởi hành không hợp lệ' });
    if (!TRIP_STATUSES.includes(finalStatus)) return res.status(400).json({ error: 'Trạng thái chuyến không hợp lệ' });
    if (!(Number(finalPrice) >= 0)) return res.status(400).json({ error: 'Giá vé không hợp lệ' });
    if (existing.status === 'cancelled' && finalStatus !== 'cancelled') {
      return res.status(400).json({ error: 'Chuyến đã hủy (các vé đã bị hủy theo), không thể mở lại. Hãy tạo chuyến mới.' });
    }
    if (!TRIP_TRANSITIONS[existing.status].includes(finalStatus)) {
      return res.status(400).json({ error: `Không thể chuyển chuyến từ "${TRIP_STATUS_VN[existing.status]}" về "${TRIP_STATUS_VN[finalStatus]}"` });
    }

    const vehicleChanged = finalVehicleId !== existing.vehicle_id;
    const routeChanged = finalRouteId !== existing.route_id;
    const driverChanged = finalDriverId !== existing.driver_id;
    const detailsChanged = vehicleChanged || routeChanged || driverChanged
      || finalDeparture !== existing.departure_time || Number(finalPrice) !== Number(existing.price);

    // BR10: chuyến đã có vé ĐÃ THANH TOÁN không được sửa (đổi tuyến/xe/tài xế/giờ/giá) cho đến khi các vé liên quan được xử lý.
    // Đổi trạng thái (đặc biệt là "Đã hủy") vẫn được phép để giữ lịch sử giao dịch.
    if (detailsChanged) {
      const paid = await dbGet(`SELECT COUNT(*)::int c FROM tickets WHERE trip_id = ? AND payment_status='paid' AND ticket_status='confirmed'`, [existing.id]);
      if (paid.c > 0) {
        return res.status(409).json({ error: `Chuyến đã có ${paid.c} vé đã thanh toán nên không được sửa thông tin. Hãy xử lý (hủy/hoàn tiền) các vé liên quan trước, hoặc chuyển chuyến sang "Đã hủy".` });
      }
    }

    const route = await dbGet('SELECT * FROM routes WHERE id = ?', [finalRouteId]);
    const vehicle = await dbGet('SELECT * FROM vehicles WHERE id = ?', [finalVehicleId]);
    const driver = finalDriverId ? await dbGet('SELECT * FROM drivers WHERE id = ?', [finalDriverId]) : null;
    if (!route) return res.status(404).json({ error: 'Tuyến không tồn tại' });
    if (!vehicle) return res.status(404).json({ error: 'Xe không tồn tại' });
    if (finalDriverId && !driver) return res.status(404).json({ error: 'Tài xế không tồn tại' });

    // Chỉ kiểm tra tài nguyên/lịch cho phần vừa thay đổi và khi chuyến vẫn còn hiệu lực (chưa hủy)
    if (finalStatus !== 'cancelled') {
      const notReady = checkResourceReady({
        route: routeChanged ? route : null, vehicle: vehicleChanged ? vehicle : null, driver: driverChanged ? driver : null
      });
      if (notReady) return res.status(409).json({ error: notReady });
    }

    // Đổi xe: sơ đồ ghế phải sinh lại theo xe mới — chỉ làm được khi chuyến chưa có vé còn hiệu lực / ghế đang giữ
    if (vehicleChanged) {
      const busy = await dbGet(
        `SELECT (SELECT COUNT(*) FROM tickets WHERE trip_id = ? AND ticket_status='confirmed')::int AS tickets,
                (SELECT COUNT(*) FROM seats WHERE trip_id = ? AND status IN ('held','booked'))::int AS seats`, [existing.id, existing.id]);
      if (busy.tickets > 0 || busy.seats > 0) {
        return res.status(409).json({ error: 'Chuyến đã có vé hoặc ghế đang được giữ, không thể đổi xe. Hãy hủy chuyến và tạo chuyến mới.' });
      }
    }

    const arrival = arrival_time !== undefined ? (arrival_time ? normalizeLocal(arrival_time) : null)
      : ((routeChanged || finalDeparture !== existing.departure_time) && route.duration_minutes
        ? addMinutesLocal(finalDeparture, route.duration_minutes) : existing.arrival_time);

    const cancelling = existing.status !== 'cancelled' && finalStatus === 'cancelled';
    let cancelledTickets = [];

    try {
    await withTransaction(async (tx) => {
      // BR03: kiểm tra trùng lịch ngay trong transaction (có khóa) rồi mới ghi
      // Chỉ kiểm tra khi lịch thật sự đổi (xe/tài xế/tuyến/giờ) — đổi trạng thái đơn thuần không bị chặn bởi lịch của chuyến khác
      const scheduleChanged = vehicleChanged || driverChanged || routeChanged || finalDeparture !== existing.departure_time;
      if (finalStatus !== 'cancelled' && scheduleChanged) {
        await lockSchedule(tx);
        const conflict = await findScheduleConflict({
          vehicle_id: finalVehicleId, driver_id: finalDriverId, departure_time: finalDeparture,
          duration_minutes: route.duration_minutes, excludeTripId: req.params.id
        }, tx);
        if (conflict) throw new ScheduleConflictError(conflict);
      }
      await tx.run(`UPDATE trips SET route_id=?, vehicle_id=?, driver_id=?, departure_time=?, arrival_time=?, price=?, status=? WHERE id=?`,
        [finalRouteId, finalVehicleId, finalDriverId, finalDeparture, arrival, Number(finalPrice), finalStatus, req.params.id]);

      if (vehicleChanged) {
        await tx.run('DELETE FROM seats WHERE trip_id = ?', [existing.id]);
        await insertSeats(tx, existing.id, generateSeatLayout(vehicle.total_seats, vehicle.floors || 1));
      }

      // capNhatTrangThai(): chuyến bị hủy kéo theo hủy các vé còn hiệu lực (huyVeDoHuyChuyen) — vé đã thanh toán
      // phát sinh yêu cầu hoàn tiền "Chờ xác nhận" để Admin xử lý (UC21)
      if (cancelling) {
        const live = await tx.all(`SELECT * FROM tickets WHERE trip_id = ? AND ticket_status='confirmed'`, [existing.id]);
        for (const t of live) {
          if (await cancelTicketTx(tx, t, REASON.TRIP_CANCELLED)) cancelledTickets.push(t);
        }
        // Ghế còn lại đang được khách chọn giữ tạm: nhả hết (chuyến đã hủy không bán nữa)
        await tx.run(`UPDATE seats SET status='available', hold_expires_at=NULL, hold_token=NULL WHERE trip_id = ? AND status='held'`, [existing.id]);
      }
    });
    } catch (e) {
      if (e instanceof ScheduleConflictError) return res.status(409).json({ error: e.message });
      throw e;
    }

    for (const t of cancelledTickets) {
      notifyTicketCancelled({
        phone: t.passenger_phone, email: t.passenger_email, ticketCode: t.ticket_code,
        reasonText: 'Chuyến xe bị hủy bởi nhà xe. Nếu bạn đã thanh toán, yêu cầu hoàn tiền đã được ghi nhận và nhà xe sẽ xử lý.'
      }).catch(() => {});
    }

    const out = withSeatCounts(await dbGet(TRIP_JOIN + ' WHERE t.id = ?', [req.params.id]));
    res.json({ ...out, cancelled_tickets: cancelledTickets.length });
  } catch (e) { next(e); }
});

// UC18: xóa chuyến — BR10: chuyến đã có vé (kể cả vé đã hủy) không được xóa để giữ lịch sử giao dịch; hãy chuyển sang "Đã hủy"
router.delete('/:id', adminRequired, async (req, res, next) => {
  try {
    const hasTickets = await dbGet(`SELECT COUNT(*)::int c FROM tickets WHERE trip_id = ?`, [req.params.id]);
    if (hasTickets.c > 0) return res.status(400).json({ error: 'Chuyến đã có vé đặt, không thể xóa. Hãy hủy chuyến thay vì xóa.' });
    await dbRun('DELETE FROM trips WHERE id = ?', [req.params.id]);
    res.json({ success: true });
  } catch (e) { next(e); }
});

module.exports = router;

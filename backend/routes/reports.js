const express = require('express');
const { dbGet, dbAll } = require('../db');
const { adminRequired } = require('../middleware/auth');

const router = express.Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const fillRate = (sold, capacity) => (capacity > 0 ? Math.round((sold / capacity) * 1000) / 10 : 0);

// R30–R34: tổng quan và thống kê. Mọi báo cáo lọc được theo khoảng thời gian, tuyến hoặc chuyến.
//  - Chỉ số về VÉ (doanh thu, vé đã bán, vé hủy, theo ngày, theo khách) lọc theo NGÀY ĐẶT VÉ (giờ Việt Nam).
//  - Chỉ số về CHUYẾN (số chuyến, tỷ lệ lấp đầy, theo chuyến, theo xe) lọc theo NGÀY KHỞI HÀNH của chuyến.
router.get('/summary', adminRequired, async (req, res, next) => {
  try {
    const { from, to, route_id, trip_id } = req.query;
    for (const d of [from, to]) {
      if (d && (!DATE_RE.test(d) || Number.isNaN(new Date(d + 'T00:00:00Z').getTime()))) {
        return res.status(400).json({ error: 'Ngày lọc không hợp lệ' });
      }
    }
    if (from && to && from > to) return res.status(400).json({ error: 'Ngày bắt đầu không được sau ngày kết thúc' });

    // ---- Bộ lọc phía vé (bảng tickets `tk`) ----
    const localDay = `(tk.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`;
    const tkDate = (from ? ` AND ${localDay} >= ?::date ` : '') + (to ? ` AND ${localDay} <= ?::date ` : '');
    const tkDateParams = [...(from ? [from] : []), ...(to ? [to] : [])];
    const scope = (route_id ? ' AND tk.trip_id IN (SELECT id FROM trips WHERE route_id = ?) ' : '') + (trip_id ? ' AND tk.trip_id = ? ' : '');
    const scopeParams = [...(route_id ? [route_id] : []), ...(trip_id ? [trip_id] : [])];
    const tkParams = [...tkDateParams, ...scopeParams];

    // ---- Bộ lọc phía chuyến (bảng trips `t`) ----
    const tripScope = (route_id ? ' AND t.route_id = ? ' : '') + (trip_id ? ' AND t.id = ? ' : '')
      + (from ? ' AND substr(t.departure_time,1,10) >= ? ' : '') + (to ? ' AND substr(t.departure_time,1,10) <= ? ' : '');
    const tripParams = [...scopeParams, ...(from ? [from] : []), ...(to ? [to] : [])];

    // BR12: doanh thu tính trên mọi vé "Đã thanh toán"; vé đã hoàn tiền có payment_status='refunded' nên tự bị trừ.
    // Vé đã hủy nhưng chưa/không được hoàn tiền (hoàn tiền chờ xử lý hoặc bị từ chối) vẫn là tiền nhà xe đang giữ nên vẫn tính.
    const PAID = `tk.payment_status='paid'`;

    // Thống kê vé theo từng chuyến (dùng chung cho báo cáo theo chuyến và theo xe)
    const TRIP_STATS = `
      LEFT JOIN (SELECT trip_id, COUNT(*)::int AS seats_total FROM seats GROUP BY trip_id) sc ON sc.trip_id = t.id
      LEFT JOIN (
        SELECT trip_id,
          COALESCE(SUM(json_array_length(seat_codes::json)) FILTER (WHERE payment_status='paid' AND ticket_status='confirmed'), 0)::int AS seats_sold,
          (COUNT(*) FILTER (WHERE payment_status='paid'))::int AS tickets,
          COALESCE(SUM(total_price) FILTER (WHERE payment_status='paid'), 0) AS revenue,
          (COUNT(*) FILTER (WHERE ticket_status='cancelled'))::int AS cancelled
        FROM tickets GROUP BY trip_id
      ) x ON x.trip_id = t.id`;

    // Chạy song song các truy vấn độc lập để trang báo cáo tải nhanh (kể cả khi DB đặt ở xa)
    const [
      revenue, cancelled, totalTrips, totalCustomers, totalVehicles,
      byRouteTickets, byRouteTrips, byDay, byTrip, byVehicle, topCustomers, frequent, pendingRefunds, pendingPayments
    ] = await Promise.all([
      dbGet(`
        SELECT COALESCE(SUM(total_price),0) AS revenue, COUNT(*)::int AS ticket_count,
               COALESCE(SUM(json_array_length(seat_codes::json)) FILTER (WHERE tk.ticket_status='confirmed'),0)::int AS seats_used
        FROM tickets tk WHERE ${PAID} ${tkDate} ${scope}
      `, tkParams),
      dbGet(`SELECT COUNT(*)::int c FROM tickets tk WHERE ticket_status='cancelled' ${tkDate} ${scope}`, tkParams),
      dbGet(`SELECT COUNT(*)::int c FROM trips t WHERE 1=1 ${tripScope}`, tripParams),
      dbGet(`SELECT COUNT(*)::int c FROM users WHERE role='customer'`),
      dbGet(`SELECT COUNT(*)::int c FROM vehicles`),
      dbAll(`
        SELECT r.id, r.origin, r.destination,
          (COUNT(*) FILTER (WHERE ${PAID}))::int AS tickets,
          COALESCE(SUM(tk.total_price) FILTER (WHERE ${PAID}), 0) AS revenue,
          (COUNT(*) FILTER (WHERE tk.ticket_status='cancelled'))::int AS cancelled
        FROM tickets tk
        JOIN trips t ON t.id = tk.trip_id
        JOIN routes r ON r.id = t.route_id
        WHERE 1=1 ${tkDate} ${scope}
        GROUP BY r.id
      `, tkParams),
      dbAll(`
        SELECT r.id, r.origin, r.destination, COUNT(*)::int AS trips
        FROM trips t JOIN routes r ON r.id = t.route_id
        WHERE t.status != 'cancelled' ${tripScope}
        GROUP BY r.id
      `, tripParams),
      dbAll(`
        SELECT to_char(${localDay}, 'YYYY-MM-DD') AS day, COALESCE(SUM(tk.total_price),0) AS revenue, COUNT(*)::int AS tickets
        FROM tickets tk
        WHERE ${PAID} ${tkDate} ${scope}
        GROUP BY day ORDER BY day ASC
      `, tkParams),
      dbAll(`
        SELECT t.id, r.origin, r.destination, t.departure_time, t.status, v.plate_number,
          COALESCE(sc.seats_total, 0) AS seats_total, COALESCE(x.seats_sold, 0) AS seats_sold,
          COALESCE(x.tickets, 0) AS tickets, COALESCE(x.revenue, 0) AS revenue, COALESCE(x.cancelled, 0) AS cancelled
        FROM trips t
        JOIN routes r ON r.id = t.route_id
        JOIN vehicles v ON v.id = t.vehicle_id
        ${TRIP_STATS}
        WHERE 1=1 ${tripScope}
        ORDER BY revenue DESC, t.departure_time DESC LIMIT 20
      `, tripParams),
      dbAll(`
        SELECT v.id, v.plate_number, v.vehicle_type,
          (COUNT(*) FILTER (WHERE t.status != 'cancelled'))::int AS trips,
          COALESCE(SUM(x.revenue), 0) AS revenue,
          COALESCE(SUM(x.seats_sold) FILTER (WHERE t.status != 'cancelled'), 0)::int AS seats_sold,
          COALESCE(SUM(sc.seats_total) FILTER (WHERE t.status != 'cancelled'), 0)::int AS seats_capacity
        FROM vehicles v
        JOIN trips t ON t.vehicle_id = v.id
        ${TRIP_STATS}
        WHERE 1=1 ${tripScope}
        GROUP BY v.id ORDER BY revenue DESC LIMIT 20
      `, tripParams),
      dbAll(`
        SELECT u.full_name, u.phone, COUNT(tk.id)::int AS tickets, COALESCE(SUM(tk.total_price),0) AS spent
        FROM users u
        JOIN tickets tk ON tk.user_id = u.id
        WHERE u.role='customer' AND ${PAID} ${tkDate} ${scope}
        GROUP BY u.id ORDER BY spent DESC LIMIT 10
      `, tkParams),
      dbGet(`
        SELECT COUNT(*)::int c FROM (
          SELECT tk.user_id FROM tickets tk
          WHERE tk.user_id IS NOT NULL AND ${PAID} ${tkDate} ${scope}
          GROUP BY tk.user_id HAVING COUNT(*) >= 2
        ) q
      `, tkParams),
      dbGet(`SELECT COUNT(*)::int c FROM tickets WHERE refund_status='pending'`),
      dbGet(`SELECT COUNT(*)::int c FROM tickets WHERE payment_status='pending' AND ticket_status != 'cancelled'`)
    ]);

    // Gộp số vé (theo ngày đặt) và số chuyến (theo ngày khởi hành) của từng tuyến vào một dòng
    const routeMap = new Map();
    for (const r of byRouteTickets) routeMap.set(r.id, { ...r, trips: 0 });
    for (const r of byRouteTrips) {
      const row = routeMap.get(r.id) || { id: r.id, origin: r.origin, destination: r.destination, tickets: 0, revenue: 0, cancelled: 0 };
      row.trips = r.trips;
      routeMap.set(r.id, row);
    }
    const by_route = Array.from(routeMap.values()).sort((a, b) => Number(b.revenue) - Number(a.revenue)).slice(0, 50);

    const capacityAll = byVehicle.reduce((s, v) => s + v.seats_capacity, 0);
    const soldAll = byVehicle.reduce((s, v) => s + v.seats_sold, 0);

    res.json({
      revenue: revenue.revenue,
      ticket_count: revenue.ticket_count,
      seats_used: revenue.seats_used,
      cancelled_count: cancelled.c,
      total_trips: totalTrips.c,
      total_customers: totalCustomers.c,
      total_vehicles: totalVehicles.c,
      frequent_customers: frequent.c,
      fill_rate: fillRate(soldAll, capacityAll),
      pending_refunds: pendingRefunds.c,
      pending_payments: pendingPayments.c,
      by_route,
      by_day: byDay,
      by_trip: byTrip.map(t => ({ ...t, fill_rate: fillRate(t.seats_sold, t.seats_total) })),
      by_vehicle: byVehicle.map(v => ({ ...v, fill_rate: fillRate(v.seats_sold, v.seats_capacity) })),
      top_customers: topCustomers
    });
  } catch (e) { next(e); }
});

module.exports = router;

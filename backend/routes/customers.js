const express = require('express');
const { dbGet, dbAll } = require('../db');
const { adminRequired } = require('../middleware/auth');

const router = express.Router();

router.get('/', adminRequired, async (req, res, next) => {
  try {
    const { q } = req.query;
    let sql = `
      SELECT u.id, u.full_name, u.phone, u.email, u.created_at,
        COUNT(tk.id)::int AS total_tickets,
        COALESCE(SUM(CASE WHEN tk.payment_status = 'paid' THEN tk.total_price ELSE 0 END), 0) AS total_spent  -- BR12: chỉ tính vé đã thanh toán (vé đã hoàn tiền tự bị loại)
      FROM users u
      LEFT JOIN tickets tk ON tk.user_id = u.id
      WHERE u.role = 'customer'
    `;
    const params = [];
    if (q) { sql += ' AND (u.full_name ILIKE ? OR u.phone ILIKE ? OR u.email ILIKE ?) '; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
    sql += ' GROUP BY u.id ORDER BY u.created_at DESC';
    res.json(await dbAll(sql, params));
  } catch (e) { next(e); }
});

router.get('/:id', adminRequired, async (req, res, next) => {
  try {
    const user = await dbGet(`SELECT id, full_name, phone, email, created_at FROM users WHERE id = ? AND role='customer'`, [req.params.id]);
    if (!user) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    const tickets = await dbAll(`
      SELECT tk.*, r.origin, r.destination, t.departure_time
      FROM tickets tk JOIN trips t ON t.id = tk.trip_id JOIN routes r ON r.id = t.route_id
      WHERE tk.user_id = ? ORDER BY tk.created_at DESC`, [req.params.id]);
    res.json({ ...user, tickets: tickets.map(x => {
      let seat_codes = [];
      try { seat_codes = JSON.parse(x.seat_codes); } catch (e) { console.error('Dữ liệu ghế không hợp lệ cho vé', x.id); }
      return { ...x, seat_codes };
    }) });
  } catch (e) { next(e); }
});

module.exports = router;

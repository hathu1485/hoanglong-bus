const express = require('express');
const { v4: uuid } = require('uuid');
const { dbGet, dbAll, dbRun } = require('../db');
const { adminRequired } = require('../middleware/auth');

const router = express.Router();

const ROUTE_STATUSES = ['active', 'inactive']; // TrangThaiTuyen: Đang hoạt động / Ngừng hoạt động

function parseRow(r) {
  if (!r) return r;
  let stops = [];
  if (r.stops) {
    try { stops = JSON.parse(r.stops); } catch (e) { console.error('Dữ liệu điểm dừng không hợp lệ cho tuyến', r.id); }
  }
  return { ...r, stops };
}

router.get('/', async (req, res, next) => {
  try {
    const rows = await dbAll('SELECT * FROM routes ORDER BY created_at DESC');
    res.json(rows.map(parseRow));
  } catch (e) { next(e); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const row = await dbGet('SELECT * FROM routes WHERE id = ?', [req.params.id]);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy tuyến' });
    res.json(parseRow(row));
  } catch (e) { next(e); }
});

// UC17: thêm tuyến — kiểm tra thông tin hợp lệ và tuyến chưa tồn tại
router.post('/', adminRequired, async (req, res, next) => {
  try {
    const { stops, distance_km, duration_minutes } = req.body;
    const origin = String(req.body.origin || '').trim();
    const destination = String(req.body.destination || '').trim();
    if (!origin || !destination) return res.status(400).json({ error: 'Thiếu điểm đi / điểm đến' });
    if (origin.toLowerCase() === destination.toLowerCase()) return res.status(400).json({ error: 'Điểm đi và điểm đến không được trùng nhau' });
    if ((distance_km != null && distance_km !== '' && !(Number(distance_km) > 0)) ||
        (duration_minutes != null && duration_minutes !== '' && !(Number(duration_minutes) > 0))) {
      return res.status(400).json({ error: 'Khoảng cách / thời gian di chuyển phải lớn hơn 0' });
    }
    const dup = await dbGet('SELECT id FROM routes WHERE LOWER(origin) = LOWER(?) AND LOWER(destination) = LOWER(?)', [origin, destination]);
    if (dup) return res.status(409).json({ error: 'Tuyến này đã tồn tại' });
    const id = uuid();
    await dbRun(`INSERT INTO routes (id, origin, destination, stops, distance_km, duration_minutes, status) VALUES (?,?,?,?,?,?, 'active')`,
      [id, origin, destination, JSON.stringify(stops || []), distance_km || null, duration_minutes || null]);
    res.status(201).json(parseRow(await dbGet('SELECT * FROM routes WHERE id = ?', [id])));
  } catch (e) { next(e); }
});

router.put('/:id', adminRequired, async (req, res, next) => {
  try {
    const existing = await dbGet('SELECT * FROM routes WHERE id = ?', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy tuyến' });
    const { stops, distance_km, duration_minutes, status } = req.body;
    const origin = req.body.origin !== undefined ? String(req.body.origin).trim() : existing.origin;
    const destination = req.body.destination !== undefined ? String(req.body.destination).trim() : existing.destination;
    if (!origin || !destination) return res.status(400).json({ error: 'Thiếu điểm đi / điểm đến' });
    if (origin.toLowerCase() === destination.toLowerCase()) return res.status(400).json({ error: 'Điểm đi và điểm đến không được trùng nhau' });
    if (status !== undefined && !ROUTE_STATUSES.includes(status)) return res.status(400).json({ error: 'Trạng thái tuyến không hợp lệ' });
    const dup = await dbGet('SELECT id FROM routes WHERE LOWER(origin) = LOWER(?) AND LOWER(destination) = LOWER(?) AND id != ?', [origin, destination, req.params.id]);
    if (dup) return res.status(409).json({ error: 'Tuyến này đã tồn tại' });
    await dbRun(`UPDATE routes SET origin=?, destination=?, stops=?, distance_km=?, duration_minutes=?, status=? WHERE id=?`,
      [
        origin,
        destination,
        stops !== undefined ? JSON.stringify(stops) : existing.stops,
        distance_km ?? existing.distance_km,
        duration_minutes ?? existing.duration_minutes,
        status ?? existing.status,
        req.params.id
      ]);
    res.json(parseRow(await dbGet('SELECT * FROM routes WHERE id = ?', [req.params.id])));
  } catch (e) { next(e); }
});

// xoaTuyen() — XÓA MỀM theo BR09: tuyến đã phát sinh chuyến (hoặc vé) không bị xóa vật lý mà chuyển sang "Ngừng hoạt động"
// để bảo toàn lịch sử và báo cáo; tuyến chưa phát sinh chuyến nào thì được xóa hẳn.
router.delete('/:id', adminRequired, async (req, res, next) => {
  try {
    const existing = await dbGet('SELECT id FROM routes WHERE id = ?', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy tuyến' });
    const used = await dbGet(`SELECT COUNT(*)::int c FROM trips WHERE route_id = ?`, [req.params.id]);
    if (used.c > 0) {
      await dbRun(`UPDATE routes SET status='inactive' WHERE id = ?`, [req.params.id]);
      return res.json({ success: true, soft: true, message: 'Tuyến đã phát sinh chuyến nên được chuyển sang "Ngừng hoạt động" (xóa mềm) để giữ lịch sử.' });
    }
    await dbRun('DELETE FROM routes WHERE id = ?', [req.params.id]);
    res.json({ success: true, soft: false });
  } catch (e) { next(e); }
});

module.exports = router;

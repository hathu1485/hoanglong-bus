const express = require('express');
const { v4: uuid } = require('uuid');
const { dbGet, dbAll, dbRun } = require('../db');
const { adminRequired } = require('../middleware/auth');

const router = express.Router();

const VEHICLE_STATUSES = ['active', 'maintenance', 'inactive']; // TrangThaiXe: Đang hoạt động / Bảo trì / Ngừng hoạt động

function validateVehicle({ total_seats, floors, status }) {
  if (!(Number.isInteger(Number(total_seats)) && Number(total_seats) > 0)) return 'Số ghế phải là số nguyên lớn hơn 0';
  if (![1, 2].includes(Number(floors))) return 'Số tầng chỉ có thể là 1 hoặc 2';
  if (!VEHICLE_STATUSES.includes(status)) return 'Trạng thái xe không hợp lệ';
  return null;
}

router.get('/', adminRequired, async (req, res, next) => {
  try {
    const rows = await dbAll('SELECT * FROM vehicles ORDER BY created_at DESC');
    res.json(rows);
  } catch (e) { next(e); }
});

router.get('/:id', adminRequired, async (req, res, next) => {
  try {
    const row = await dbGet('SELECT * FROM vehicles WHERE id = ?', [req.params.id]);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy xe' });
    res.json(row);
  } catch (e) { next(e); }
});

router.post('/', adminRequired, async (req, res, next) => {
  try {
    const { plate_number, vehicle_type, total_seats, floors, status, amenities } = req.body;
    if (!plate_number || !vehicle_type || !total_seats) {
      return res.status(400).json({ error: 'Thiếu biển số / loại xe / số ghế' });
    }
    const bad = validateVehicle({ total_seats, floors: floors || 1, status: status || 'active' });
    if (bad) return res.status(400).json({ error: bad });
    const dup = await dbGet('SELECT id FROM vehicles WHERE plate_number = ?', [plate_number]);
    if (dup) return res.status(409).json({ error: 'Biển số xe đã tồn tại' });
    const id = uuid();
    await dbRun(`INSERT INTO vehicles (id, plate_number, vehicle_type, total_seats, floors, status, amenities)
      VALUES (?,?,?,?,?,?,?)`, [id, plate_number, vehicle_type, total_seats, floors || 1, status || 'active', amenities || '']);
    res.status(201).json(await dbGet('SELECT * FROM vehicles WHERE id = ?', [id]));
  } catch (e) { next(e); }
});

router.put('/:id', adminRequired, async (req, res, next) => {
  try {
    const existing = await dbGet('SELECT * FROM vehicles WHERE id = ?', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy xe' });
    const { plate_number, vehicle_type, total_seats, floors, status, amenities } = req.body;
    const bad = validateVehicle({
      total_seats: total_seats ?? existing.total_seats, floors: floors ?? existing.floors, status: status ?? existing.status
    });
    if (bad) return res.status(400).json({ error: bad });
    if (plate_number && plate_number !== existing.plate_number) {
      const dup = await dbGet('SELECT id FROM vehicles WHERE plate_number = ? AND id != ?', [plate_number, req.params.id]);
      if (dup) return res.status(409).json({ error: 'Biển số xe đã tồn tại' });
    }
    await dbRun(`UPDATE vehicles SET plate_number=?, vehicle_type=?, total_seats=?, floors=?, status=?, amenities=? WHERE id=?`,
      [
        plate_number ?? existing.plate_number,
        vehicle_type ?? existing.vehicle_type,
        total_seats ?? existing.total_seats,
        floors ?? existing.floors,
        status ?? existing.status,
        amenities ?? existing.amenities,
        req.params.id
      ]);
    res.json(await dbGet('SELECT * FROM vehicles WHERE id = ?', [req.params.id]));
  } catch (e) { next(e); }
});

// xoaXe() — XÓA MỀM theo BR09: xe đã phát sinh chuyến (hoặc vé) không bị xóa vật lý mà chuyển sang "Ngừng hoạt động"
// để bảo toàn lịch sử và báo cáo; xe chưa phát sinh chuyến nào thì được xóa hẳn.
router.delete('/:id', adminRequired, async (req, res, next) => {
  try {
    const existing = await dbGet('SELECT id FROM vehicles WHERE id = ?', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy xe' });
    const used = await dbGet(`SELECT COUNT(*)::int c FROM trips WHERE vehicle_id = ?`, [req.params.id]);
    if (used.c > 0) {
      await dbRun(`UPDATE vehicles SET status='inactive' WHERE id = ?`, [req.params.id]);
      return res.json({ success: true, soft: true, message: 'Xe đã phát sinh chuyến nên được chuyển sang "Ngừng hoạt động" (xóa mềm) để giữ lịch sử.' });
    }
    await dbRun('DELETE FROM vehicles WHERE id = ?', [req.params.id]);
    res.json({ success: true, soft: false });
  } catch (e) { next(e); }
});

module.exports = router;

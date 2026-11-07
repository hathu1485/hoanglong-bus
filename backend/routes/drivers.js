const express = require('express');
const { v4: uuid } = require('uuid');
const { dbGet, dbAll, dbRun } = require('../db');
const { adminRequired } = require('../middleware/auth');

const router = express.Router();

const DRIVER_STATUSES = ['active', 'on_leave', 'inactive']; // TrangThaiTaiXe: Đang làm việc / Nghỉ phép / Ngừng làm việc

router.get('/', adminRequired, async (req, res, next) => {
  try {
    res.json(await dbAll('SELECT * FROM drivers ORDER BY created_at DESC'));
  } catch (e) { next(e); }
});

router.get('/:id', adminRequired, async (req, res, next) => {
  try {
    const row = await dbGet('SELECT * FROM drivers WHERE id = ?', [req.params.id]);
    if (!row) return res.status(404).json({ error: 'Không tìm thấy tài xế' });
    res.json(row);
  } catch (e) { next(e); }
});

router.post('/', adminRequired, async (req, res, next) => {
  try {
    const { full_name, phone, license_number, license_class, experience_years, status, note } = req.body;
    if (!full_name || !phone || !license_number) {
      return res.status(400).json({ error: 'Thiếu họ tên / SĐT / số bằng lái' });
    }
    if (status && !DRIVER_STATUSES.includes(status)) return res.status(400).json({ error: 'Trạng thái tài xế không hợp lệ' });
    const dup = await dbGet('SELECT id FROM drivers WHERE license_number = ?', [license_number]);
    if (dup) return res.status(409).json({ error: 'Số giấy phép lái xe đã tồn tại' });
    const id = uuid();
    await dbRun(`INSERT INTO drivers (id, full_name, phone, license_number, license_class, experience_years, status, note)
      VALUES (?,?,?,?,?,?,?,?)`, [id, full_name, phone, license_number, license_class || '', experience_years || 0, status || 'active', note || '']);
    res.status(201).json(await dbGet('SELECT * FROM drivers WHERE id = ?', [id]));
  } catch (e) { next(e); }
});

router.put('/:id', adminRequired, async (req, res, next) => {
  try {
    const existing = await dbGet('SELECT * FROM drivers WHERE id = ?', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy tài xế' });
    const { full_name, phone, license_number, license_class, experience_years, status, note } = req.body;
    if (status && !DRIVER_STATUSES.includes(status)) return res.status(400).json({ error: 'Trạng thái tài xế không hợp lệ' });
    if (license_number && license_number !== existing.license_number) {
      const dup = await dbGet('SELECT id FROM drivers WHERE license_number = ? AND id != ?', [license_number, req.params.id]);
      if (dup) return res.status(409).json({ error: 'Số giấy phép lái xe đã tồn tại' });
    }
    await dbRun(`UPDATE drivers SET full_name=?, phone=?, license_number=?, license_class=?, experience_years=?, status=?, note=? WHERE id=?`,
      [
        full_name ?? existing.full_name,
        phone ?? existing.phone,
        license_number ?? existing.license_number,
        license_class ?? existing.license_class,
        experience_years ?? existing.experience_years,
        status ?? existing.status,
        note ?? existing.note,
        req.params.id
      ]);
    res.json(await dbGet('SELECT * FROM drivers WHERE id = ?', [req.params.id]));
  } catch (e) { next(e); }
});

// xoaTaiXe() — XÓA MỀM theo BR09: tài xế đã phát sinh chuyến (hoặc vé) không bị xóa vật lý mà chuyển sang "Ngừng làm việc"
// để bảo toàn lịch sử và báo cáo; tài xế chưa phát sinh chuyến nào thì được xóa hẳn.
router.delete('/:id', adminRequired, async (req, res, next) => {
  try {
    const existing = await dbGet('SELECT id FROM drivers WHERE id = ?', [req.params.id]);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy tài xế' });
    const used = await dbGet(`SELECT COUNT(*)::int c FROM trips WHERE driver_id = ?`, [req.params.id]);
    if (used.c > 0) {
      await dbRun(`UPDATE drivers SET status='inactive' WHERE id = ?`, [req.params.id]);
      return res.json({ success: true, soft: true, message: 'Tài xế đã phát sinh chuyến nên được chuyển sang "Ngừng làm việc" (xóa mềm) để giữ lịch sử.' });
    }
    await dbRun('DELETE FROM drivers WHERE id = ?', [req.params.id]);
    res.json({ success: true, soft: false });
  } catch (e) { next(e); }
});

module.exports = router;

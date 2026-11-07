// Thông tin thanh toán + mã QR cho khách (công khai: chỉ chứa tài khoản nhận tiền của nhà xe)
const express = require('express');
const { paymentInfo } = require('../utils/vietqr');
const router = express.Router();

router.get('/info', async (req, res, next) => {
  try {
    const amount = Number(req.query.amount);
    const code = String(req.query.code || '');
    if (!Number.isInteger(amount) || amount < 1000 || amount > 500000000) return res.status(400).json({ error: 'Số tiền không hợp lệ' });
    if (!/^[A-Z0-9]{6,25}$/.test(code)) return res.status(400).json({ error: 'Mã vé không hợp lệ' });
    res.json(await paymentInfo(amount, code));
  } catch (e) { next(e); }
});

module.exports = router;

// Giới hạn số lần gọi theo IP trong một khoảng thời gian (chống dò mật khẩu / OTP, NFR05–NFR06).
// Lưu trong bộ nhớ tiến trình: đủ cho 1 máy chủ; nếu chạy nhiều bản sao cần dùng kho dùng chung (Redis...).
function rateLimit({ windowMs, max, message }) {
  const hits = new Map(); // key -> { count, resetAt }
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, Math.max(windowMs, 60000));
  timer.unref();

  return (req, res, next) => {
    const key = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.resetAt <= now) { h = { count: 0, resetAt: now + windowMs }; hits.set(key, h); }
    h.count++;
    if (h.count > max) {
      res.set('Retry-After', String(Math.ceil((h.resetAt - now) / 1000)));
      return res.status(429).json({ error: message || 'Bạn thao tác quá nhiều lần, vui lòng thử lại sau ít phút' });
    }
    next();
  };
}

module.exports = { rateLimit };

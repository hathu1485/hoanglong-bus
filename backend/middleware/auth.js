const jwt = require('jsonwebtoken');
const SECRET = process.env.JWT_SECRET || 'hoanglong-bus-secret-key-2026';

function authRequired(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Thiếu token xác thực' });
  }
  try {
    const token = header.split(' ')[1];
    const payload = jwt.verify(token, SECRET);
    req.user = payload;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Token không hợp lệ hoặc đã hết hạn' });
  }
}

function adminRequired(req, res, next) {
  authRequired(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Chỉ quản trị viên mới được phép thực hiện' });
    }
    next();
  });
}

// Optional auth: attaches req.user if token present, but doesn't block
function authOptional(req, res, next) {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    try {
      req.user = jwt.verify(header.split(' ')[1], SECRET);
    } catch (e) { /* ignore */ }
  }
  next();
}

module.exports = { authRequired, adminRequired, authOptional, SECRET };

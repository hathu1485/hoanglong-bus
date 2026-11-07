// Giờ hiện tại theo múi giờ Việt Nam (UTC+7, không có giờ mùa hè), dạng chuỗi "YYYY-MM-DDTHH:mm:ss"
// — cùng định dạng với cột departure_time nên có thể so sánh trực tiếp bằng chuỗi.
function nowVN() {
  return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 19);
}

// Chuẩn hóa chuỗi giờ địa phương về dạng "YYYY-MM-DDTHH:mm:ss" (ô datetime-local chỉ gửi "YYYY-MM-DDTHH:mm").
// Trả về null nếu không phải thời điểm hợp lệ.
function normalizeLocal(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim().replace(' ', 'T');
  const m = s.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const out = `${m[1]}T${m[2]}:${m[3] || '00'}`;
  return Number.isNaN(new Date(out + 'Z').getTime()) ? null : out;
}

// Cộng thêm số phút vào chuỗi giờ địa phương (không phụ thuộc múi giờ máy chủ)
function addMinutesLocal(str, minutes) {
  const norm = normalizeLocal(str);
  if (!norm) return null;
  return new Date(new Date(norm + 'Z').getTime() + minutes * 60000).toISOString().slice(0, 19);
}

module.exports = { nowVN, normalizeLocal, addMinutesLocal };

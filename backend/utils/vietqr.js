// ===== Tạo mã VietQR (chuẩn NAPAS 247 / EMVCo) để khách quét bằng app ngân hàng, MoMo, ZaloPay =====
// Không gọi dịch vụ bên ngoài: chuỗi QR được tạo tại chỗ rồi vẽ thành ảnh SVG.
const QRCode = require('qrcode');

// Tài khoản NHẬN TIỀN của nhà xe — đặt trong backend/.env (xem hướng dẫn trong file .env)
function bankConfig() {
  return {
    bin: (process.env.BANK_BIN || '970436').trim(),                 // mã ngân hàng NAPAS (mặc định Vietcombank)
    bank_name: (process.env.BANK_NAME || 'Vietcombank').trim(),
    account_number: (process.env.BANK_ACCOUNT_NUMBER || '0123456789').replace(/\s/g, ''),
    account_name: (process.env.BANK_ACCOUNT_NAME || 'CTY TNHH NHA XE HOANG LONG').trim(),
    configured: !!process.env.BANK_ACCOUNT_NUMBER
  };
}

const tlv = (id, value) => `${id}${String(value.length).padStart(2, '0')}${value}`;

function crc16(str) { // CRC-16/CCITT-FALSE
  let crc = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function buildPayload({ bin, account_number }, amount, memo) {
  const consumer = tlv('00', bin) + tlv('01', account_number);
  const merchantInfo = tlv('00', 'A000000727') + tlv('01', consumer) + tlv('02', 'QRIBFTTA');
  const body =
    tlv('00', '01') +
    tlv('01', amount ? '12' : '11') +      // 12 = QR động (có số tiền)
    tlv('38', merchantInfo) +
    tlv('53', '704') +
    (amount ? tlv('54', String(Math.round(amount))) : '') +
    tlv('58', 'VN') +
    tlv('62', tlv('08', memo.slice(0, 25))) +
    '6304';
  return body + crc16(body);
}

async function paymentInfo(amount, memo) {
  const cfg = bankConfig();
  const payload = buildPayload(cfg, amount, memo);
  const qr_svg = await QRCode.toString(payload, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', width: 220 });
  return { bank_name: cfg.bank_name, account_number: cfg.account_number, account_name: cfg.account_name, configured: cfg.configured, memo, amount, qr_svg };
}

module.exports = { paymentInfo, buildPayload, crc16, bankConfig };

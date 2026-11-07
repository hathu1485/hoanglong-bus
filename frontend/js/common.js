// ===== Hoàng Long Bus - Shared frontend helpers =====
const API_BASE = '/api';

const Auth = {
  getToken(){ return localStorage.getItem('hl_token'); },
  getUser(){ try { return JSON.parse(localStorage.getItem('hl_user') || 'null'); } catch(e){ return null; } },
  setSession(user, token){
    localStorage.setItem('hl_token', token);
    localStorage.setItem('hl_user', JSON.stringify(user));
  },
  logout(){
    localStorage.removeItem('hl_token');
    localStorage.removeItem('hl_user');
    window.location.href = '/index.html';
  },
  isLoggedIn(){ return !!this.getToken(); },
  isAdmin(){ const u = this.getUser(); return u && u.role === 'admin'; }
};

async function api(path, { method = 'GET', body, auth = true } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && Auth.getToken()) headers['Authorization'] = `Bearer ${Auth.getToken()}`;
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch(e) { /* no body */ }
  if (!res.ok) {
    const msg = (data && data.error) ? data.error : `Lỗi ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

function toast(message, type = 'info') {
  let container = document.querySelector('.toast');
  if (!container) {
    container = document.createElement('div');
    container.className = 'toast';
    document.body.appendChild(container);
  }
  const el = document.createElement('div');
  el.className = `toast-item ${type === 'error' ? 'error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function formatVND(n) {
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(n || 0);
}

function formatDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso.replace(' ', 'T'));
  const weekday = d.toLocaleDateString('vi-VN', { weekday: 'short' });
  const date = d.toLocaleDateString('vi-VN');
  const time = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  return `${time} · ${weekday}, ${date}`;
}

function formatDuration(minutes) {
  if (!minutes) return '';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h > 0 ? h + 'g ' : ''}${m > 0 ? m + 'p' : ''}`.trim();
}

const STATUS_LABELS = {
  active: 'Đang hoạt động', inactive: 'Ngừng hoạt động', maintenance: 'Bảo trì', on_leave: 'Nghỉ phép',
  scheduled: 'Đã lên lịch', departed: 'Đã khởi hành', completed: 'Đã hoàn thành', cancelled: 'Đã hủy',
  available: 'Còn trống', held: 'Đang giữ', booked: 'Đã đặt', locked: 'Khóa',
  paid: 'Đã thanh toán', unpaid: 'Chưa thanh toán', refunded: 'Đã hoàn tiền', confirmed: 'Đã đặt chỗ',
  none: 'Không hoàn tiền', pending: 'Chờ hoàn tiền', rejected: 'Từ chối hoàn tiền'
};

function statusBadge(status) {
  const label = STATUS_LABELS[status] || status;
  return `<span class="badge badge-${status}">${label}</span>`;
}

// Nhãn riêng cho trạng thái THANH TOÁN (khác với trạng thái hoàn tiền — cả hai đều dùng chung
// giá trị "pending" nhưng ý nghĩa khác nhau, nên không thể dùng chung STATUS_LABELS)
const PAYMENT_STATUS_LABELS = {
  unpaid: 'Chưa thanh toán',
  pending: 'Chờ xác nhận thanh toán',
  paid: 'Đã thanh toán',
  failed: 'Thanh toán thất bại',
  refunded: 'Đã hoàn tiền'
};
function paymentStatusBadge(status) {
  const label = PAYMENT_STATUS_LABELS[status] || status;
  return `<span class="badge badge-pay-${status}">${label}</span>`;
}

// Thoát ký tự HTML khi chèn dữ liệu do người dùng nhập (tên, lý do hủy...) vào innerHTML
function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const PAYMENT_METHOD_LABELS = { cash: 'Tiền mặt tại quầy / trên xe', bank_transfer: 'Chuyển khoản ngân hàng', e_wallet: 'Ví điện tử (Momo/ZaloPay)' };

// Lý do hủy: hệ thống tự ghi mã (hold_expired / trip_cancelled), còn lại là lý do do khách nhập
function cancelReasonText(reason) {
  if (reason === 'hold_expired') return 'Hết hạn giữ chỗ (quá 10 phút chưa hoàn tất thanh toán)';
  if (reason === 'trip_cancelled') return 'Chuyến xe bị nhà xe hủy';
  return reason || '';
}

// Mã phiên giữ ghế: nhận diện "chủ" của các ghế đang giữ tạm (khách chưa đăng nhập vẫn giữ được ghế).
// Lưu theo từng chuyến trong sessionStorage nên tải lại trang vẫn lấy lại được ghế đang giữ của mình.
function getHoldToken(tripId) {
  const key = `hl_hold_${tripId}`;
  let t = null;
  try { t = sessionStorage.getItem(key); } catch (e) { /* trình duyệt chặn storage */ }
  if (!t) {
    t = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : (Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
    try { sessionStorage.setItem(key, t); } catch (e) { /* bỏ qua */ }
  }
  return t;
}

// Đồng hồ đếm ngược dạng "mm:ss"
function formatCountdown(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function initNavbar() {
  const slot = document.getElementById('navAuthSlot');
  if (!slot) return;
  const user = Auth.getUser();
  if (user) {
    slot.innerHTML = `
      <div class="relative" id="userMenuRoot">
        <button id="userMenuBtn" class="flex items-center gap-2 text-sm font-medium text-white/90 hover:text-white">
          <span class="w-8 h-8 rounded-full bg-gold flex items-center justify-center text-navy font-bold">${user.full_name.charAt(0).toUpperCase()}</span>
          ${user.full_name.split(' ').slice(-1)[0]}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" class="opacity-70"><path d="M6 9l6 6 6-6"/></svg>
        </button>
        <div id="userMenuDropdown" class="absolute right-0 top-full mt-2 w-48 bg-white rounded-xl shadow-xl border border-gray-100 py-2 hidden z-50">
          ${user.role === 'admin' ? '<a href="/admin.html" class="block px-4 py-2.5 text-sm text-ink hover:bg-gray-50">🏢 Trang quản trị</a>' : ''}
          <a href="/my-tickets.html" class="block px-4 py-2.5 text-sm text-ink hover:bg-gray-50">🎫 Vé của tôi</a>
          <a href="/account.html" class="block px-4 py-2.5 text-sm text-ink hover:bg-gray-50">⚙️ Tài khoản của tôi</a>
          <button onclick="Auth.logout()" class="w-full text-left px-4 py-2.5 text-sm text-red-600 hover:bg-gray-50">🚪 Đăng xuất</button>
        </div>
      </div>`;

    const btn = document.getElementById('userMenuBtn');
    const dropdown = document.getElementById('userMenuDropdown');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      dropdown.classList.toggle('hidden');
    });
    document.addEventListener('click', (e) => {
      if (!document.getElementById('userMenuRoot').contains(e.target)) {
        dropdown.classList.add('hidden');
      }
    });
  } else {
    slot.innerHTML = `
      <a href="/login.html" class="text-sm font-medium text-white/90 hover:text-white">Đăng nhập</a>
      <a href="/register.html" class="btn-gold text-sm !py-2 !px-4">Đăng ký</a>`;
  }
}


// ===== Thanh toán chuyển khoản / ví điện tử: mã QR VietQR thật do máy chủ tạo (quét bằng app ngân hàng, MoMo, ZaloPay) =====
const paymentInfoCache = {};
async function loadPaymentInfo(ticket) {
  const key = `${ticket.ticket_code}|${ticket.total_price}`;
  if (!paymentInfoCache[key]) paymentInfoCache[key] = api(`/payment/info?amount=${Math.round(ticket.total_price)}&code=${encodeURIComponent(ticket.ticket_code)}`, { auth: false });
  return paymentInfoCache[key];
}

// Trả về HTML hướng dẫn thanh toán cho chuyển khoản / ví điện tử (có mã QR). Tiền mặt do trang gọi tự xử lý.
async function onlinePaymentHtml(ticket, method) {
  let info;
  try { info = await loadPaymentInfo(ticket); }
  catch (e) { return `<p class="text-sm text-red-500">Không tạo được mã QR thanh toán: ${esc(e.message)}</p>`; }
  const qr = `<div class="w-48 h-48 mx-auto bg-white border border-gray-200 rounded-xl p-2 [&>svg]:w-full [&>svg]:h-full">${info.qr_svg}</div>`;
  const rows = `
    <div class="bg-gray-50 rounded-xl p-4 text-sm space-y-1 border border-gray-100 mt-3">
      <p><span class="text-gray-400">Ngân hàng:</span> <b>${esc(info.bank_name)}</b></p>
      <p><span class="text-gray-400">Số tài khoản:</span> <b>${esc(info.account_number)}</b></p>
      <p><span class="text-gray-400">Chủ tài khoản:</span> <b>${esc(info.account_name)}</b></p>
      <p><span class="text-gray-400">Số tiền:</span> <b>${formatVND(ticket.total_price)}</b></p>
      <p><span class="text-gray-400">Nội dung CK:</span> <b>${esc(ticket.ticket_code)}</b></p>
    </div>`;
  const intro = method === 'e_wallet'
    ? `Mở ứng dụng <b>Momo/ZaloPay</b> (hoặc app ngân hàng), chọn <b>Quét mã QR</b> và quét mã bên dưới để thanh toán <b>${formatVND(ticket.total_price)}</b>. Số tiền và nội dung <b>${esc(ticket.ticket_code)}</b> đã được điền sẵn.`
    : `Quét mã QR bằng app ngân hàng hoặc chuyển khoản thủ công theo thông tin bên dưới, nội dung ghi <b>đúng mã vé</b>:`;
  return `<p class="text-sm text-gray-600 mb-3">${intro}</p>${qr}${rows}`;
}

// ===== Tài khoản ngân hàng của khách (để nhà xe hoàn tiền khi hủy vé) =====
const BANK_NAMES = ['Vietcombank', 'VietinBank', 'BIDV', 'Agribank', 'Techcombank', 'MB Bank', 'ACB', 'VPBank', 'TPBank', 'Sacombank', 'HDBank', 'VIB', 'SHB', 'SeABank', 'OCB', 'MSB', 'Eximbank', 'LPBank', 'Nam A Bank', 'Bac A Bank', 'NCB', 'Ví MoMo', 'Ví ZaloPay'];
function bankFieldsHtml(p, v = {}) {
  return `
    <datalist id="${p}BankList">${BANK_NAMES.map(b => `<option value="${b}">`).join('')}</datalist>
    <div class="grid grid-cols-2 gap-3">
      <div>
        <label class="text-xs font-semibold text-gray-500 uppercase">Ngân hàng</label>
        <input id="${p}Bank" list="${p}BankList" maxlength="60" value="${esc(v.refund_bank_name || '')}" placeholder="VD: Vietcombank" class="input-lux mt-1">
      </div>
      <div>
        <label class="text-xs font-semibold text-gray-500 uppercase">Số tài khoản</label>
        <input id="${p}Acc" inputmode="numeric" maxlength="24" value="${esc(v.refund_bank_account || '')}" placeholder="VD: 0123456789" class="input-lux mt-1">
      </div>
    </div>
    <div class="mt-3">
      <label class="text-xs font-semibold text-gray-500 uppercase">Tên chủ tài khoản</label>
      <input id="${p}Holder" maxlength="100" value="${esc(v.refund_account_holder || '')}" placeholder="VD: NGUYEN VAN A" class="input-lux mt-1 uppercase">
    </div>`;
}
function readBankFields(p) {
  const g = (id) => (document.getElementById(p + id) || {}).value || '';
  return { refund_bank_name: g('Bank').trim(), refund_bank_account: g('Acc').trim(), refund_account_holder: g('Holder').trim() };
}

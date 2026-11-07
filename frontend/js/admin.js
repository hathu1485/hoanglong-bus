// ===== Hoàng Long Bus - Admin Panel Logic =====

if (!Auth.isLoggedIn() || !Auth.isAdmin()) {
  window.location.href = '/login.html';
}

initNavbar();

const VIEW_TITLES = {
  vehicles: 'Quản lý xe', drivers: 'Quản lý tài xế',
  routes: 'Quản lý tuyến', trips: 'Quản lý chuyến', tickets: 'Quản lý vé',
  customers: 'Quản lý khách hàng', reports: 'Báo cáo - Doanh thu'
};

// Cache dùng chung giữa các view (danh sách xe/tài xế/tuyến để chọn trong dropdown)
const cache = { vehicles: [], drivers: [], routes: [], trips: [] };

async function refreshCache() {
  [cache.vehicles, cache.drivers, cache.routes] = await Promise.all([
    api('/vehicles'), api('/drivers'), api('/routes')
  ]);
}

let ticketPollInterval = null;

function switchView(view) {
  document.querySelectorAll('.sidebar-link[data-view]').forEach(el => {
    el.classList.toggle('active', el.dataset.view === view);
  });
  document.querySelectorAll('.mobile-tab[data-view]').forEach(el => {
    el.classList.toggle('mobile-tab-active', el.dataset.view === view);
  });
  document.getElementById('pageTitle').textContent = VIEW_TITLES[view];
  window.location.hash = view;
  RENDERERS[view]();

  // Tự làm mới bảng vé mỗi 30 giây khi đang xem "Quản lý vé", để đồng hồ đếm ngược
  // hạn thanh toán (10 phút) luôn cập nhật đúng và vé hết hạn được hệ thống hủy hiện ra kịp thời
  clearInterval(ticketPollInterval);
  if (view === 'tickets') {
    ticketPollInterval = setInterval(() => {
      // Không tự làm mới nếu admin đang gõ vào ô tìm kiếm, tránh gián đoạn thao tác
      if (document.activeElement && document.activeElement.id === 'ticketSearch') return;
      fetchAndRenderTickets();
    }, 30000);
  }
}

// Menu bên (desktop) và thanh tab (điện thoại/máy tính bảng) dùng chung một bộ xử lý
document.addEventListener('click', (e) => {
  const el = e.target.closest('#sidebarNav [data-view], #mobileNav [data-view]');
  if (el) switchView(el.dataset.view);
});

// ===== Phân trang: bảng nào có nhiều hơn PAGE_SIZE dòng sẽ tự chia thành nhiều trang (Trước / 1 2 3 … / Sau) =====
const PAGE_SIZE = 10;
const pageState = {}; // nhớ trang đang xem của từng bảng; tự về trang 1 khi số dòng thay đổi (vd. vừa lọc)

function applyPaging() {
  document.querySelectorAll('#viewContent table.table-lux').forEach((table, ti) => {
    const wrap = table.closest('.card-lux') || table.parentElement;
    const rows = Array.from(table.querySelectorAll('tbody > tr')).filter(tr => !tr.querySelector('td[colspan]'));
    const oldBar = wrap.nextElementSibling;
    if (oldBar && oldBar.classList.contains('pager')) oldBar.remove();
    if (rows.length <= PAGE_SIZE) return;
    const key = `${window.location.hash}|${ti}`;
    const st = pageState[key] && pageState[key].total === rows.length ? pageState[key] : (pageState[key] = { page: 1, total: rows.length });
    const pages = Math.ceil(rows.length / PAGE_SIZE);
    const bar = document.createElement('div');
    bar.className = 'pager flex flex-wrap items-center justify-between gap-3 mt-3 text-sm';
    wrap.after(bar);
    const draw = () => {
      st.page = Math.min(Math.max(1, st.page), pages);
      rows.forEach((tr, i) => { tr.style.display = (i >= (st.page - 1) * PAGE_SIZE && i < st.page * PAGE_SIZE) ? '' : 'none'; });
      const from = (st.page - 1) * PAGE_SIZE + 1, to = Math.min(rows.length, st.page * PAGE_SIZE);
      const nums = [];
      for (let n = 1; n <= pages; n++) if (n === 1 || n === pages || Math.abs(n - st.page) <= 1) nums.push(n); else if (nums[nums.length - 1] !== '…') nums.push('…');
      const btn = (label, page, active, disabled) => `<button data-page="${page}" ${disabled ? 'disabled' : ''} class="px-3 py-1.5 rounded-md border text-xs font-semibold ${active ? 'bg-cyan-500 text-white border-cyan-500' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'} ${disabled ? 'opacity-40 cursor-not-allowed' : ''}">${label}</button>`;
      bar.innerHTML = `<span class="text-gray-400">Hiển thị ${from}–${to} / ${rows.length}</span>
        <div class="flex items-center gap-1 flex-wrap">${btn('‹ Trước', st.page - 1, false, st.page === 1)}${nums.map(n => n === '…' ? '<span class="px-1 text-gray-400">…</span>' : btn(n, n, n === st.page, false)).join('')}${btn('Sau ›', st.page + 1, false, st.page === pages)}</div>`;
    };
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-page]');
      if (!b || b.disabled) return;
      st.page = Number(b.dataset.page); draw();
      wrap.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    draw();
  });
}

function content(html) { document.getElementById('viewContent').innerHTML = html; applyPaging(); }

function sectionHeader(title, btnLabel, btnOnClick) {
  return `
    <div class="flex items-center justify-between mb-5">
      <h2 class="font-display text-lg font-bold">${title}</h2>
      ${btnLabel ? `<button onclick="${btnOnClick}" class="btn-gold text-sm !py-2 !px-4">+ ${btnLabel}</button>` : ''}
    </div>`;
}

// ===================== MODAL HELPERS =====================
function openModal(title, bodyHtml, { onSubmit, submitLabel = 'Lưu' } = {}) {
  const root = document.getElementById('modalRoot');
  root.innerHTML = `
    <div class="modal-backdrop" id="activeModal">
      <div class="modal-box">
        <div class="p-6 border-b flex items-center justify-between">
          <h3 class="font-display text-lg font-bold">${title}</h3>
          <button onclick="closeModal()" class="text-gray-400 hover:text-gray-700 text-xl leading-none">×</button>
        </div>
        <form id="modalForm" class="p-6 space-y-4">
          ${bodyHtml}
          <div class="flex gap-3 pt-2">
            <button type="submit" class="btn-gold flex-1">${submitLabel}</button>
            <button type="button" onclick="closeModal()" class="btn-outline-gold flex-1">Hủy</button>
          </div>
        </form>
      </div>
    </div>`;
  document.getElementById('modalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = 'Đang lưu...';
    try {
      await onSubmit(new FormData(e.target));
      closeModal();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false; btn.textContent = submitLabel;
    }
  });
}
function closeModal() { document.getElementById('modalRoot').innerHTML = ''; }

function field(label, name, opts = {}) {
  const { type = 'text', value = '', required = true, placeholder = '' } = opts;
  return `
    <div>
      <label class="text-xs font-semibold text-gray-500 uppercase">${label}</label>
      <input name="${name}" type="${type}" value="${esc(value ?? '')}" ${required ? 'required' : ''} placeholder="${esc(placeholder)}" class="input-lux mt-1">
    </div>`;
}
function selectField(label, name, options, selectedValue = '') {
  return `
    <div>
      <label class="text-xs font-semibold text-gray-500 uppercase">${label}</label>
      <select name="${name}" class="input-lux mt-1" required>
        ${options.map(o => `<option value="${esc(o.value)}" ${String(o.value) === String(selectedValue) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
      </select>
    </div>`;
}

function statCard(label, value, icon) {
  return `<div class="card-lux p-5">
    <div class="text-2xl mb-2">${icon}</div>
    <p class="font-display text-2xl font-bold">${value}</p>
    <p class="text-xs text-gray-500 uppercase mt-1">${label}</p>
  </div>`;
}

// ===================== QUẢN LÝ XE =====================
async function renderVehicles() {
  content(`<div class="skeleton h-40 w-full"></div>`);
  const vehicles = await api('/vehicles');
  cache.vehicles = vehicles;
  content(`
    ${sectionHeader('Danh sách xe (' + vehicles.length + ')', 'Thêm xe', 'openVehicleModal()')}
    <div class="card-lux overflow-x-auto">
      <table class="table-lux">
        <thead><tr><th>Biển số</th><th>Loại xe</th><th>Số ghế</th><th>Số tầng</th><th>Trạng thái</th><th>Tiện ích</th><th class="col-sticky">Thao tác</th></tr></thead>
        <tbody>
          ${vehicles.map(v => `
            <tr>
              <td class="font-semibold">${esc(v.plate_number)}</td>
              <td>${esc(v.vehicle_type)}</td>
              <td>${v.total_seats}</td>
              <td>${v.floors}</td>
              <td>${statusBadge(v.status)}</td>
              <td class="text-gray-400 text-xs max-w-[200px] truncate">${esc(v.amenities || '')}</td>
              <td class="col-sticky text-right whitespace-nowrap">
                <button onclick="openVehicleModal('${esc(v.id)}')" class="text-gold text-xs font-semibold mr-3">Sửa</button>
                <button onclick="deleteVehicle('${esc(v.id)}')" class="text-red-500 text-xs font-semibold">Xóa</button>
              </td>
            </tr>`).join('') || `<tr><td colspan="7" class="text-center text-gray-400 py-8">Chưa có xe nào</td></tr>`}
        </tbody>
      </table>
    </div>
  `);
}

function openVehicleModal(ref = null) {
  const v = typeof ref === 'string' ? cache.vehicles.find(x => x.id === ref) : ref;
  const isEdit = !!v;
  openModal(isEdit ? 'Sửa thông tin xe' : 'Thêm xe mới', `
    ${field('Biển số xe', 'plate_number', { value: v?.plate_number, placeholder: '29B-123.45' })}
    ${field('Loại xe', 'vehicle_type', { value: v?.vehicle_type, placeholder: 'Giường nằm 34 chỗ' })}
    ${field('Tổng số ghế', 'total_seats', { type: 'number', value: v?.total_seats ?? 34 })}
    ${field('Số tầng', 'floors', { type: 'number', value: v?.floors ?? 1 })}
    ${selectField('Trạng thái', 'status', [
      { value: 'active', label: 'Hoạt động' }, { value: 'maintenance', label: 'Bảo trì' }, { value: 'inactive', label: 'Ngừng hoạt động' }
    ], v?.status || 'active')}
    ${field('Tiện ích (mô tả)', 'amenities', { value: v?.amenities, required: false, placeholder: 'Wifi, Nước uống, Điều hòa...' })}
  `, {
    submitLabel: isEdit ? 'Cập nhật' : 'Thêm xe',
    onSubmit: async (fd) => {
      const payload = {
        plate_number: fd.get('plate_number'), vehicle_type: fd.get('vehicle_type'),
        total_seats: Number(fd.get('total_seats')), floors: Number(fd.get('floors')),
        status: fd.get('status'), amenities: fd.get('amenities')
      };
      if (isEdit) await api(`/vehicles/${v.id}`, { method: 'PUT', body: payload });
      else await api('/vehicles', { method: 'POST', body: payload });
      toast(isEdit ? 'Đã cập nhật xe' : 'Đã thêm xe mới');
      renderVehicles();
    }
  });
}

async function deleteVehicle(id) {
  if (!confirm('Xóa xe này?\nXe đã phát sinh chuyến sẽ được chuyển sang "Ngừng hoạt động" (xóa mềm) để giữ lịch sử; xe chưa có chuyến sẽ bị xóa hẳn.')) return;
  try {
    const r = await api(`/vehicles/${id}`, { method: 'DELETE' });
    toast(r.soft ? 'Xe đã chuyển sang "Ngừng hoạt động" (giữ lịch sử chuyến)' : 'Đã xóa xe');
    renderVehicles();
  } catch (e) { toast(e.message, 'error'); }
}

// ===================== QUẢN LÝ TÀI XẾ =====================
async function renderDrivers() {
  content(`<div class="skeleton h-40 w-full"></div>`);
  const drivers = await api('/drivers');
  cache.drivers = drivers;
  content(`
    ${sectionHeader('Danh sách tài xế (' + drivers.length + ')', 'Thêm tài xế', 'openDriverModal()')}
    <div class="card-lux overflow-x-auto">
      <table class="table-lux">
        <thead><tr><th>Họ tên</th><th>SĐT</th><th>Bằng lái</th><th>Hạng bằng</th><th>Kinh nghiệm</th><th>Trạng thái</th><th class="col-sticky">Thao tác</th></tr></thead>
        <tbody>
          ${drivers.map(d => `
            <tr>
              <td class="font-semibold">${esc(d.full_name)}</td>
              <td>${esc(d.phone)}</td>
              <td>${esc(d.license_number)}</td>
              <td>${esc(d.license_class || '-')}</td>
              <td>${esc(d.experience_years)} năm</td>
              <td>${statusBadge(d.status)}</td>
              <td class="col-sticky text-right whitespace-nowrap">
                <button onclick="openDriverModal('${esc(d.id)}')" class="text-gold text-xs font-semibold mr-3">Sửa</button>
                <button onclick="deleteDriver('${esc(d.id)}')" class="text-red-500 text-xs font-semibold">Xóa</button>
              </td>
            </tr>`).join('') || `<tr><td colspan="7" class="text-center text-gray-400 py-8">Chưa có tài xế nào</td></tr>`}
        </tbody>
      </table>
    </div>
  `);
}

function openDriverModal(ref = null) {
  const d = typeof ref === 'string' ? cache.drivers.find(x => x.id === ref) : ref;
  const isEdit = !!d;
  openModal(isEdit ? 'Sửa thông tin tài xế' : 'Thêm tài xế mới', `
    ${field('Họ và tên', 'full_name', { value: d?.full_name })}
    ${field('Số điện thoại', 'phone', { value: d?.phone })}
    ${field('Số bằng lái', 'license_number', { value: d?.license_number })}
    ${field('Hạng bằng lái', 'license_class', { value: d?.license_class, required: false, placeholder: 'FC, D, E...' })}
    ${field('Số năm kinh nghiệm', 'experience_years', { type: 'number', value: d?.experience_years ?? 0 })}
    ${selectField('Trạng thái', 'status', [
      { value: 'active', label: 'Hoạt động' }, { value: 'on_leave', label: 'Nghỉ phép' }, { value: 'inactive', label: 'Ngừng hoạt động' }
    ], d?.status || 'active')}
    ${field('Ghi chú', 'note', { value: d?.note, required: false })}
  `, {
    submitLabel: isEdit ? 'Cập nhật' : 'Thêm tài xế',
    onSubmit: async (fd) => {
      const payload = {
        full_name: fd.get('full_name'), phone: fd.get('phone'), license_number: fd.get('license_number'),
        license_class: fd.get('license_class'), experience_years: Number(fd.get('experience_years')),
        status: fd.get('status'), note: fd.get('note')
      };
      if (isEdit) await api(`/drivers/${d.id}`, { method: 'PUT', body: payload });
      else await api('/drivers', { method: 'POST', body: payload });
      toast(isEdit ? 'Đã cập nhật tài xế' : 'Đã thêm tài xế mới');
      renderDrivers();
    }
  });
}

async function deleteDriver(id) {
  if (!confirm('Xóa tài xế này?\nTài xế đã phát sinh chuyến sẽ được chuyển sang "Ngừng làm việc" (xóa mềm) để giữ lịch sử; tài xế chưa có chuyến sẽ bị xóa hẳn.')) return;
  try {
    const r = await api(`/drivers/${id}`, { method: 'DELETE' });
    toast(r.soft ? 'Tài xế đã chuyển sang "Ngừng làm việc" (giữ lịch sử chuyến)' : 'Đã xóa tài xế');
    renderDrivers();
  } catch (e) { toast(e.message, 'error'); }
}

// ===================== QUẢN LÝ TUYẾN =====================
async function renderRoutes() {
  content(`<div class="skeleton h-40 w-full"></div>`);
  const routes = await api('/routes');
  cache.routes = routes;
  content(`
    ${sectionHeader('Danh sách tuyến (' + routes.length + ')', 'Thêm tuyến', 'openRouteModal()')}
    <div class="card-lux overflow-x-auto">
      <table class="table-lux">
        <thead><tr><th>Điểm đi</th><th>Điểm đến</th><th>Điểm dừng</th><th>Khoảng cách</th><th>Thời gian dự kiến</th><th>Trạng thái</th><th class="col-sticky">Thao tác</th></tr></thead>
        <tbody>
          ${routes.map(r => `
            <tr>
              <td class="font-semibold">${esc(r.origin)}</td>
              <td class="font-semibold">${esc(r.destination)}</td>
              <td class="text-xs text-gray-500 max-w-[220px]">${esc((r.stops || []).map(s => s.name).join(', ') || '-')}</td>
              <td>${r.distance_km ? r.distance_km + ' km' : '-'}</td>
              <td>${formatDuration(r.duration_minutes) || '-'}</td>
              <td>${statusBadge(r.status || 'active')}</td>
              <td class="col-sticky text-right whitespace-nowrap">
                <button onclick="openRouteModal('${esc(r.id)}')" class="text-gold text-xs font-semibold mr-3">Sửa</button>
                <button onclick="deleteRoute('${esc(r.id)}')" class="text-red-500 text-xs font-semibold">Xóa</button>
              </td>
            </tr>`).join('') || `<tr><td colspan="7" class="text-center text-gray-400 py-8">Chưa có tuyến nào</td></tr>`}
        </tbody>
      </table>
    </div>
  `);
}

function openRouteModal(ref = null) {
  const r = typeof ref === 'string' ? cache.routes.find(x => x.id === ref) : ref;
  const isEdit = !!r;
  const stopsText = (r?.stops || []).map(s => s.name).join(', ');
  openModal(isEdit ? 'Sửa tuyến đường' : 'Thêm tuyến mới', `
    ${field('Điểm đi', 'origin', { value: r?.origin, placeholder: 'Hà Nội' })}
    ${field('Điểm đến', 'destination', { value: r?.destination, placeholder: 'Sầm Sơn' })}
    <div>
      <label class="text-xs font-semibold text-gray-500 uppercase">Các điểm dừng (cách nhau bởi dấu phẩy)</label>
      <input name="stops" value="${esc(stopsText)}" placeholder="Bến xe A, Trạm dừng B..." class="input-lux mt-1">
    </div>
    ${field('Khoảng cách (km)', 'distance_km', { type: 'number', value: r?.distance_km, required: false })}
    ${field('Thời gian dự kiến (phút)', 'duration_minutes', { type: 'number', value: r?.duration_minutes, required: false })}
    ${isEdit ? selectField('Trạng thái', 'status', [{ value: 'active', label: 'Đang hoạt động' }, { value: 'inactive', label: 'Ngừng hoạt động' }], r?.status || 'active') : ''}
  `, {
    submitLabel: isEdit ? 'Cập nhật' : 'Thêm tuyến',
    onSubmit: async (fd) => {
      const stops = (fd.get('stops') || '').split(',').map(s => s.trim()).filter(Boolean).map(name => ({ name }));
      const payload = {
        origin: fd.get('origin'), destination: fd.get('destination'), stops,
        distance_km: fd.get('distance_km') ? Number(fd.get('distance_km')) : null,
        duration_minutes: fd.get('duration_minutes') ? Number(fd.get('duration_minutes')) : null
      };
      if (isEdit) payload.status = fd.get('status');
      if (isEdit) await api(`/routes/${r.id}`, { method: 'PUT', body: payload });
      else await api('/routes', { method: 'POST', body: payload });
      toast(isEdit ? 'Đã cập nhật tuyến' : 'Đã thêm tuyến mới');
      renderRoutes();
    }
  });
}

async function deleteRoute(id) {
  if (!confirm('Xóa tuyến này?\nTuyến đã phát sinh chuyến sẽ được chuyển sang "Ngừng hoạt động" (xóa mềm, khách không còn thấy khi tìm chuyến); tuyến chưa có chuyến sẽ bị xóa hẳn.')) return;
  try {
    const r = await api(`/routes/${id}`, { method: 'DELETE' });
    toast(r.soft ? 'Tuyến đã chuyển sang "Ngừng hoạt động" (giữ lịch sử chuyến)' : 'Đã xóa tuyến');
    renderRoutes();
  } catch (e) { toast(e.message, 'error'); }
}

// ===================== QUẢN LÝ CHUYẾN =====================
let tripFilters = { from: '', to: '' };

async function renderTrips() {
  content(`<div class="skeleton h-40 w-full"></div>`);
  await refreshCache();
  await fetchAndRenderTrips();
}

async function fetchAndRenderTrips() {
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(tripFilters).filter(([,v]) => v))).toString();
  const trips = await api(`/trips?${qs}`);
  cache.trips = trips;
  content(`
    <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
      <h2 class="font-display text-lg font-bold">Danh sách chuyến (${trips.length})</h2>
      <div class="flex flex-wrap items-end gap-2">
        <div><label class="text-xs text-gray-400 block mb-1">Từ ngày</label><input type="date" id="tripFromDate" value="${tripFilters.from}" class="input-lux !py-2 text-sm"></div>
        <div><label class="text-xs text-gray-400 block mb-1">Đến ngày</label><input type="date" id="tripToDate" value="${tripFilters.to}" class="input-lux !py-2 text-sm"></div>
        <button onclick="applyTripFilter()" class="btn-gold !py-2 !px-4 text-sm">Lọc</button>
        <button onclick="clearTripFilter()" class="btn-outline-gold !py-2 !px-4 text-sm">Xóa lọc</button>
        <button onclick="openTripModal()" class="btn-gold !py-2 !px-4 text-sm">+ Thêm chuyến</button>
      </div>
    </div>
    <div class="card-lux overflow-x-auto">
      <table class="table-lux">
        <thead><tr><th>Tuyến</th><th>Khởi hành</th><th>Xe</th><th>Tài xế</th><th>Giá vé</th><th>Ghế (trống / đã đặt / tổng)</th><th>Trạng thái</th><th class="col-sticky">Thao tác</th></tr></thead>
        <tbody>
          ${trips.map(t => `
            <tr>
              <td class="font-semibold">${esc(t.origin)} → ${esc(t.destination)}</td>
              <td>${formatDateTime(t.departure_time)}</td>
              <td>${esc(t.plate_number)}</td>
              <td>${t.driver_name ? esc(t.driver_name) : '<span class="text-gray-400">Chưa phân công</span>'}</td>
              <td>${formatVND(t.price)}</td>
              <td>${t.seats_available} / ${t.seats_booked} / ${t.seats_total}</td>
              <td>${statusBadge(t.status)}</td>
              <td class="col-sticky">
                <div class="flex flex-wrap gap-1.5">
                  ${actionBtn('openSeatManageModal', t.id, 'Ghế', 'gray')}
                  ${actionBtn('viewTripTickets', t.id, 'Vé', 'gray')}
                  <button onclick="openTripModal('${esc(t.id)}')" class="text-xs font-semibold px-2.5 py-1 rounded-md border border-cyan-200 bg-cyan-50 text-gold hover:bg-cyan-100">Sửa</button>
                  ${actionBtn('deleteTrip', t.id, 'Xóa', 'red')}
                </div>
              </td>
            </tr>`).join('') || `<tr><td colspan="8" class="text-center text-gray-400 py-8">Không có chuyến nào phù hợp</td></tr>`}
        </tbody>
      </table>
    </div>
  `);
}

function applyTripFilter() {
  tripFilters.from = document.getElementById('tripFromDate').value;
  tripFilters.to = document.getElementById('tripToDate').value;
  fetchAndRenderTrips();
}
function clearTripFilter() {
  tripFilters = { from: '', to: '' };
  fetchAndRenderTrips();
}

function toLocalInputValue(iso) {
  if (!iso) return '';
  return iso.replace(' ', 'T').slice(0, 16);
}

function openTripModal(ref = null) {
  const t = typeof ref === 'string' ? cache.trips.find(x => x.id === ref) : ref;
  const isEdit = !!t;
  openModal(isEdit ? 'Sửa chuyến xe' : 'Thêm chuyến mới', `
    ${selectField('Tuyến đường', 'route_id', cache.routes.filter(r => (r.status || 'active') === 'active' || r.id === t?.route_id).map(r => ({ value: r.id, label: `${r.origin} → ${r.destination}${(r.status || 'active') === 'active' ? '' : ' (ngừng hoạt động)'}` })), t?.route_id)}
    ${selectField('Xe', 'vehicle_id', cache.vehicles.filter(v => v.status === 'active' || v.id === t?.vehicle_id).map(v => ({ value: v.id, label: `${v.plate_number} (${v.vehicle_type})${v.status === 'active' ? '' : ' — ' + (STATUS_LABELS[v.status] || v.status)}` })), t?.vehicle_id)}
    ${selectField('Tài xế', 'driver_id', [{ value: '', label: '— Chưa phân công —' }, ...cache.drivers.filter(d => d.status === 'active' || d.id === t?.driver_id).map(d => ({ value: d.id, label: d.full_name + (d.status === 'active' ? '' : ' — ' + (STATUS_LABELS[d.status] || d.status)) }))], t?.driver_id || '')}
    ${field('Giờ khởi hành', 'departure_time', { type: 'datetime-local', value: toLocalInputValue(t?.departure_time) })}
    ${field('Giá vé (VNĐ)', 'price', { type: 'number', value: t?.price ?? 200000 })}
    ${isEdit ? selectField('Trạng thái', 'status', [
      { value: 'scheduled', label: 'Đã lên lịch' }, { value: 'departed', label: 'Đã khởi hành' },
      { value: 'completed', label: 'Đã hoàn thành' }, { value: 'cancelled', label: 'Đã hủy' }
    ].filter(o => ({ scheduled: ['scheduled', 'departed', 'completed', 'cancelled'], departed: ['departed', 'completed', 'cancelled'], completed: ['completed'], cancelled: ['cancelled'] }[t.status] || []).includes(o.value)), t?.status) : ''}
    ${!isEdit ? '<p class="text-xs text-gray-400">Sơ đồ ghế được tạo tự động theo số ghế của xe; giờ đến dự kiến được tự tính từ thời gian di chuyển của tuyến. Chỉ phân công được xe "Đang hoạt động" và tài xế "Đang làm việc", không trùng lịch.</p>' : '<p class="text-xs text-gray-400">Chuyến đã có vé đã thanh toán không được sửa tuyến/xe/tài xế/giờ/giá; chỉ đổi được trạng thái. Chuyển sang "Đã hủy" sẽ hủy toàn bộ vé của chuyến.</p>'}
  `, {
    submitLabel: isEdit ? 'Cập nhật' : 'Thêm chuyến',
    onSubmit: async (fd) => {
      const payload = {
        route_id: fd.get('route_id'), vehicle_id: fd.get('vehicle_id'),
        driver_id: fd.get('driver_id') || null,
        departure_time: fd.get('departure_time'), price: Number(fd.get('price'))
      };
      if (isEdit) {
        payload.status = fd.get('status');
        if (payload.status === 'cancelled' && t.status !== 'cancelled' &&
            !confirm('Hủy chuyến này? Tất cả vé còn hiệu lực của chuyến sẽ bị hủy, vé đã thanh toán sẽ phát sinh yêu cầu hoàn tiền và khách được thông báo. Không thể mở lại chuyến đã hủy.')) {
          throw new Error('Đã bỏ qua, chuyến chưa bị hủy');
        }
        const res = await api(`/trips/${t.id}`, { method: 'PUT', body: payload });
        if (res.cancelled_tickets) toast(`Đã hủy ${res.cancelled_tickets} vé của chuyến này`);
      } else {
        await api('/trips', { method: 'POST', body: payload });
      }
      toast(isEdit ? 'Đã cập nhật chuyến' : 'Đã thêm chuyến mới');
      renderTrips();
    }
  });
}

async function deleteTrip(id) {
  if (!confirm('Xóa chuyến này? (Không thể xóa nếu đã có vé đặt)')) return;
  try {
    await api(`/trips/${id}`, { method: 'DELETE' });
    toast('Đã xóa chuyến');
    renderTrips();
  } catch (e) { toast(e.message, 'error'); }
}

// Chuyển sang "Quản lý vé" và lọc theo một chuyến (R25)
function viewTripTickets(tripId) {
  const t = cache.trips.find(x => x.id === tripId);
  ticketFilters = { status: '', payment_status: '', refund_status: '', q: '', from: '', to: '', trip_id: tripId };
  ticketTripLabel = t ? `${t.origin} → ${t.destination} · ${formatDateTime(t.departure_time)} · ${t.plate_number}` : tripId;
  switchView('tickets');
}

// ---- Quản lý ghế của 1 chuyến (khóa/mở khóa ghế) ----
let seatManageTripId = null;
let seatManageSelected = new Set();

async function openSeatManageModal(tripId) {
  seatManageTripId = tripId;
  seatManageSelected = new Set();
  const seats = await api(`/seats/trip/${tripId}`);
  const byFloor = {};
  seats.forEach(s => { (byFloor[s.floor] = byFloor[s.floor] || []).push(s); });

  let seatHtml = '';
  Object.keys(byFloor).sort().forEach(floor => {
    seatHtml += `<p class="text-xs font-semibold text-gray-400 uppercase mt-3 mb-2">Tầng ${floor}</p><div class="grid grid-cols-8 gap-2">`;
    byFloor[floor].forEach(s => {
      seatHtml += `<div class="seat ${s.status}" data-code="${s.seat_code}" data-status="${s.status}" onclick="toggleSeatManage(this)">${s.seat_code}</div>`;
    });
    seatHtml += `</div>`;
  });

  openModal('Quản lý sơ đồ ghế', `
    <div class="flex gap-4 text-xs text-gray-500 flex-wrap mb-2">
      <div class="flex items-center gap-2"><span class="seat available !w-5 !h-5 !text-[0px]"></span> Trống</div>
      <div class="flex items-center gap-2"><span class="seat booked !w-5 !h-5 !text-[0px]"></span> Đã đặt</div>
      <div class="flex items-center gap-2"><span class="seat held !w-5 !h-5 !text-[0px]"></span> Đang giữ</div>
      <div class="flex items-center gap-2"><span class="seat locked !w-5 !h-5 !text-[0px]"></span> Khóa</div>
    </div>
    <div id="seatManageMap">${seatHtml}</div>
    <p class="text-xs text-gray-400">Chọn ghế (chỉ ghế trống/khóa) rồi bấm Khóa ghế hoặc Mở khóa bên dưới.</p>
  `, {
    submitLabel: 'Khóa ghế đã chọn',
    onSubmit: async () => {
      const codes = Array.from(seatManageSelected);
      if (codes.length === 0) throw new Error('Vui lòng chọn ít nhất 1 ghế');
      await api(`/seats/trip/${seatManageTripId}/lock`, { method: 'POST', body: { seat_codes: codes, lock: true } });
      toast('Đã khóa ghế đã chọn');
      renderTrips();
    }
  });

  // Thêm nút "Mở khóa" bên cạnh nút Lưu
  const formEl = document.getElementById('modalForm');
  const btnRow = formEl.querySelector('.flex.gap-3.pt-2');
  const unlockBtn = document.createElement('button');
  unlockBtn.type = 'button';
  unlockBtn.className = 'btn-navy flex-1';
  unlockBtn.textContent = 'Mở khóa đã chọn';
  unlockBtn.onclick = async () => {
    const codes = Array.from(seatManageSelected);
    if (codes.length === 0) { toast('Vui lòng chọn ít nhất 1 ghế', 'error'); return; }
    try {
      await api(`/seats/trip/${seatManageTripId}/lock`, { method: 'POST', body: { seat_codes: codes, lock: false } });
      toast('Đã mở khóa ghế đã chọn');
      closeModal();
      renderTrips();
    } catch (e) { toast(e.message, 'error'); }
  };
  btnRow.insertBefore(unlockBtn, btnRow.children[1]);
}

function toggleSeatManage(el) {
  const status = el.dataset.status;
  if (status !== 'available' && status !== 'locked') {
    toast('Chỉ có thể chọn ghế trống hoặc ghế đang khóa', 'error');
    return;
  }
  const code = el.dataset.code;
  if (seatManageSelected.has(code)) {
    seatManageSelected.delete(code);
    el.classList.remove('selected');
    el.classList.add(status);
  } else {
    seatManageSelected.add(code);
    el.classList.remove(status);
    el.classList.add('selected');
  }
}

// ===================== QUẢN LÝ VÉ =====================
let ticketFilters = { status: '', payment_status: '', refund_status: '', q: '', from: '', to: '', trip_id: '' };
let ticketTripLabel = '';

// Hạn thanh toán của vé: vé "Chưa thanh toán" / "Thất bại" có 10 phút (hạn giữ ghế) trước khi hệ thống tự hủy (UC24).
// Vé "Chờ xác nhận" được TẠM DỪNG hạn giữ ghế trong lúc chờ Admin nên không bị hủy tự động; vé đã thanh toán / đã hủy không có hạn.
function paymentExpiryBadge(t) {
  if (t.ticket_status !== 'confirmed') return '<span class="text-gray-300 text-xs">—</span>';
  if (t.payment_status === 'pending') return '<span class="badge badge-pay-pending" title="Hạn giữ ghế tạm dừng, chờ Admin xác nhận">Tạm dừng — chờ xác nhận</span>';
  if (!t.payment_deadline || !['unpaid', 'failed'].includes(t.payment_status)) return '<span class="text-gray-300 text-xs">—</span>';
  // Dùng giờ máy chủ (server_time) để không bị lệch so với đồng hồ máy admin
  const secondsLeft = Math.ceil((new Date(t.payment_deadline) - new Date(t.server_time)) / 1000);
  if (secondsLeft <= 0) return '<span class="badge badge-pay-failed">Đã hết hạn</span>';
  const minutesLeft = Math.ceil(secondsLeft / 60);
  return `<span class="badge ${minutesLeft <= 3 ? 'badge-pay-failed' : 'badge-pay-pending'}">Còn ${minutesLeft} phút</span>`;
}

async function renderTickets() {
  content(`<div class="skeleton h-40 w-full"></div>`);
  await fetchAndRenderTickets();
}

async function fetchAndRenderTickets() {
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(ticketFilters).filter(([,v]) => v))).toString();
  const tickets = await api(`/tickets?${qs}`);
  content(`
    <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
      <h2 class="font-display text-lg font-bold">Danh sách vé (${tickets.length})</h2>
      ${ticketFilters.trip_id ? `<span class="badge badge-pay-pending">Chuyến: ${esc(ticketTripLabel)} <button onclick="clearTicketTripFilter()" class="ml-2 font-bold" title="Bỏ lọc theo chuyến">✕</button></span>` : ''}
      <div class="flex flex-wrap items-end gap-2">
         <input id="ticketSearch" placeholder="Tìm mã vé / tên / SĐT..." value="${esc(ticketFilters.q)}" class="input-lux !w-56 !py-2 text-sm">
        <select id="ticketStatusFilter" class="input-lux !w-40 !py-2 text-sm">
          <option value="">Tất cả trạng thái</option>
          <option value="confirmed" ${ticketFilters.status === 'confirmed' ? 'selected' : ''}>Đã xác nhận</option>
          <option value="cancelled" ${ticketFilters.status === 'cancelled' ? 'selected' : ''}>Đã hủy</option>
        </select>
        <select id="ticketPayFilter" class="input-lux !w-44 !py-2 text-sm">
          <option value="">Tất cả thanh toán</option>
          <option value="unpaid" ${ticketFilters.payment_status === 'unpaid' ? 'selected' : ''}>Chưa thanh toán</option>
          <option value="pending" ${ticketFilters.payment_status === 'pending' ? 'selected' : ''}>Chờ xác nhận</option>
          <option value="paid" ${ticketFilters.payment_status === 'paid' ? 'selected' : ''}>Đã thanh toán</option>
          <option value="failed" ${ticketFilters.payment_status === 'failed' ? 'selected' : ''}>Thanh toán thất bại</option>
          <option value="refunded" ${ticketFilters.payment_status === 'refunded' ? 'selected' : ''}>Đã hoàn tiền</option>
        </select>
        <select id="ticketRefundFilter" class="input-lux !w-44 !py-2 text-sm">
          <option value="">Tất cả hoàn tiền</option>
          <option value="pending" ${ticketFilters.refund_status === 'pending' ? 'selected' : ''}>Chờ hoàn tiền</option>
          <option value="refunded" ${ticketFilters.refund_status === 'refunded' ? 'selected' : ''}>Đã hoàn tiền</option>
          <option value="rejected" ${ticketFilters.refund_status === 'rejected' ? 'selected' : ''}>Từ chối hoàn tiền</option>
        </select>
        <div><label class="text-xs text-gray-400 block mb-1">Đặt vé từ ngày</label><input type="date" id="ticketFromDate" value="${ticketFilters.from}" class="input-lux !py-2 text-sm"></div>
        <div><label class="text-xs text-gray-400 block mb-1">Đến ngày</label><input type="date" id="ticketToDate" value="${ticketFilters.to}" class="input-lux !py-2 text-sm"></div>
        <button onclick="applyTicketDateFilter()" class="btn-gold !py-2 !px-4 text-sm">Lọc ngày</button>
        <button onclick="clearTicketDateFilter()" class="btn-outline-gold !py-2 !px-4 text-sm">Xóa lọc ngày</button>
      </div>
    </div>
    <div class="card-lux overflow-x-auto">
      <table class="table-lux">
        <thead><tr><th>Mã vé</th><th>Khách hàng</th><th>Tuyến</th><th>Thời gian đặt</th><th>Khởi hành</th><th>Ghế</th><th>Tiền vé</th><th>Thanh toán</th><th>Hạn thanh toán</th><th>Trạng thái</th><th>Hoàn tiền</th><th class="col-sticky">Thao tác</th></tr></thead>
        <tbody>
          ${tickets.map(t => `
            <tr>
              <td class="font-mono font-semibold text-gold">${esc(t.ticket_code)}</td>
              <td>${esc(t.passenger_name)}<br><span class="text-xs text-gray-400">${esc(t.passenger_phone)}</span></td>
              <td>${esc(t.origin)} → ${esc(t.destination)}</td>
              <td class="whitespace-nowrap">${formatDateTime(t.created_at)}</td>
              <td>${formatDateTime(t.departure_time)}</td>
              <td>${esc(t.seat_codes.join(', '))}</td>
              <td>${formatVND(t.total_price)}</td>
              <td>${paymentStatusBadge(t.payment_status)}</td>
              <td>${paymentExpiryBadge(t)}</td>
              <td title="${esc(cancelReasonText(t.cancel_reason))}">${statusBadge(t.ticket_status)}</td>
              <td>${t.refund_status !== 'none' ? statusBadge(t.refund_status) : '<span class="text-gray-300 text-xs">—</span>'}${t.refund_status !== 'none' ? (t.refund_bank_account ? `<div class="text-xs text-gray-600 mt-1 leading-snug min-w-[150px]">🏦 <b>${esc(t.refund_bank_name)}</b><br>STK: <b>${esc(t.refund_bank_account)}</b><br>${esc(t.refund_account_holder)}<br>Hoàn: <b>${formatVND(t.total_price)}</b></div>` : '') : ''}</td>
              <td class="col-sticky">
                <div class="flex flex-wrap gap-1.5 min-w-[190px]">
                  ${t.payment_status === 'pending' && t.ticket_status !== 'cancelled' ? `${actionBtn('confirmPayment', t.id, 'Xác nhận đã nhận tiền', 'green')}${actionBtn('rejectPayment', t.id, 'Từ chối', 'red')}` : ''}
                  ${t.payment_status === 'unpaid' && t.ticket_status !== 'cancelled' && t.payment_method === 'cash' ? actionBtn('confirmPayment', t.id, 'Xác nhận thu tiền mặt', 'green') : ''}
                  ${t.refund_status === 'pending' ? `${actionBtn('confirmRefund', t.id, 'Xác nhận hoàn tiền', 'green')}${actionBtn('rejectRefund', t.id, 'Từ chối', 'red')}` : ''}
                  ${t.ticket_status !== 'cancelled' ? actionBtn('adminCancelTicket', t.id, 'Hủy vé', 'gray') : ''}
                </div>
              </td>
            </tr>`).join('') || `<tr><td colspan="12" class="text-center text-gray-400 py-8">Không có vé nào phù hợp</td></tr>`}
        </tbody>
      </table>
    </div>
  `);

  document.getElementById('ticketSearch').addEventListener('input', debounce((e) => { ticketFilters.q = e.target.value; fetchAndRenderTickets(); }, 400));
  document.getElementById('ticketStatusFilter').addEventListener('change', (e) => { ticketFilters.status = e.target.value; fetchAndRenderTickets(); });
  document.getElementById('ticketPayFilter').addEventListener('change', (e) => { ticketFilters.payment_status = e.target.value; fetchAndRenderTickets(); });
  document.getElementById('ticketRefundFilter').addEventListener('change', (e) => { ticketFilters.refund_status = e.target.value; fetchAndRenderTickets(); });
}

function clearTicketTripFilter() {
  ticketFilters.trip_id = '';
  ticketTripLabel = '';
  fetchAndRenderTickets();
}

function applyTicketDateFilter() {
  ticketFilters.from = document.getElementById('ticketFromDate').value;
  ticketFilters.to = document.getElementById('ticketToDate').value;
  fetchAndRenderTickets();
}
function clearTicketDateFilter() {
  ticketFilters.from = '';
  ticketFilters.to = '';
  fetchAndRenderTickets();
}

function debounce(fn, ms) {
  let t; return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// Nút hành động dạng "chip" đồng nhất kích thước — dùng chung cho các bảng quản trị
// để các nút luôn thẳng hàng, không bị lệch dù mỗi dòng có số lượng nút khác nhau
function actionBtn(fnName, id, label, color) {
  const palette = {
    green: 'text-green-700 border-green-200 bg-green-50 hover:bg-green-100',
    red: 'text-red-600 border-red-200 bg-red-50 hover:bg-red-100',
    gray: 'text-gray-500 border-gray-200 bg-gray-50 hover:bg-gray-100'
  };
  return `<button onclick="${fnName}('${id}')" class="text-xs font-semibold px-2.5 py-1 rounded-md border whitespace-nowrap ${palette[color] || palette.gray}">${label}</button>`;
}

// Admin kiểm tra sao kê/giao dịch thật rồi mới xác nhận — đây là bước DUY NHẤT
// khiến vé thật sự chuyển sang "Đã thanh toán". Dùng chung cho cả 2 trường hợp:
// (1) khách đã bấm "Tôi đã thanh toán" (payment_status='pending'), hoặc
// (2) admin trực tiếp thu tiền mặt (payment_status='unpaid'/'failed')
async function confirmPayment(id) {
  if (!confirm('Xác nhận đã kiểm tra và nhận được khoản thanh toán này?')) return;
  try {
    await api(`/tickets/${id}/confirm-payment`, { method: 'POST' });
    toast('Đã xác nhận thanh toán thành công');
    fetchAndRenderTickets();
  } catch (e) { toast(e.message, 'error'); }
}

// Admin không tìm thấy giao dịch khớp — từ chối, vé chuyển sang "Thanh toán thất bại"
async function rejectPayment(id) {
  if (!confirm('Không tìm thấy giao dịch phù hợp? Vé sẽ chuyển sang trạng thái "Thanh toán thất bại".')) return;
  try {
    await api(`/tickets/${id}/reject-payment`, { method: 'POST' });
    toast('Đã từ chối yêu cầu thanh toán');
    fetchAndRenderTickets();
  } catch (e) { toast(e.message, 'error'); }
}

async function adminCancelTicket(id) {
  const reason = prompt('Hủy vé này? Ghế sẽ được trả lại; nếu vé đã thanh toán thì yêu cầu hoàn tiền sẽ được tạo để xử lý.\n\nLý do hủy (không bắt buộc):', '');
  if (reason === null) return;
  try {
    await api(`/tickets/${id}/cancel`, { method: 'POST', body: { reason } });
    toast('Đã hủy vé');
    fetchAndRenderTickets();
  } catch (e) { toast(e.message, 'error'); }
}

async function confirmRefund(id) {
  if (!confirm('Xác nhận đã hoàn tiền cho khách hàng?')) return;
  try {
    await api(`/tickets/${id}/confirm-refund`, { method: 'POST' });
    toast('Đã xác nhận hoàn tiền');
    fetchAndRenderTickets();
  } catch (e) { toast(e.message, 'error'); }
}

async function rejectRefund(id) {
  if (!confirm('Từ chối yêu cầu hoàn tiền này?')) return;
  try {
    await api(`/tickets/${id}/reject-refund`, { method: 'POST' });
    toast('Đã từ chối yêu cầu hoàn tiền');
    fetchAndRenderTickets();
  } catch (e) { toast(e.message, 'error'); }
}

// ===================== KHÁCH HÀNG =====================
let customerSearchQuery = '';

async function renderCustomers() {
  content(`<div class="skeleton h-40 w-full"></div>`);
  await fetchAndRenderCustomers();
}

async function fetchAndRenderCustomers() {
  const qs = customerSearchQuery ? `?q=${encodeURIComponent(customerSearchQuery)}` : '';
  const customers = await api(`/customers${qs}`);
  content(`
    <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
      <h2 class="font-display text-lg font-bold">Danh sách khách hàng (${customers.length})</h2>
      <input id="customerSearch" placeholder="Tìm theo tên / SĐT / email..." value="${esc(customerSearchQuery)}" class="input-lux !w-64 !py-2 text-sm">
    </div>
    <div class="card-lux overflow-x-auto">
      <table class="table-lux">
        <thead><tr><th>Họ tên</th><th>SĐT</th><th>Email</th><th>Số vé đã đặt</th><th>Tổng chi tiêu</th><th>Ngày tham gia</th><th></th></tr></thead>
        <tbody>
          ${customers.map(c => `
            <tr>
              <td class="font-semibold">${esc(c.full_name)}</td>
              <td>${esc(c.phone)}</td>
              <td>${esc(c.email || '-')}</td>
              <td>${c.total_tickets}</td>
              <td>${formatVND(c.total_spent)}</td>
              <td>${new Date(c.created_at).toLocaleDateString('vi-VN')}</td>
              <td>${actionBtn('openCustomerDetail', c.id, 'Lịch sử', 'gray')}</td>
            </tr>`).join('') || `<tr><td colspan="7" class="text-center text-gray-400 py-8">Không tìm thấy khách hàng nào</td></tr>`}
        </tbody>
      </table>
    </div>
  `);
  document.getElementById('customerSearch').addEventListener('input', debounce((e) => {
    customerSearchQuery = e.target.value;
    fetchAndRenderCustomers();
  }, 400));
}

// R29: lịch sử đặt vé, số vé và tổng chi tiêu của từng khách hàng
async function openCustomerDetail(id) {
  try {
    const c = await api(`/customers/${id}`);
    const paid = c.tickets.filter(t => t.payment_status === 'paid');
    const spent = paid.reduce((s, t) => s + Number(t.total_price), 0);
    document.getElementById('modalRoot').innerHTML = `
      <div class="modal-backdrop" id="activeModal">
        <div class="modal-box" style="max-width:820px;width:95vw">
          <div class="p-6 border-b flex items-center justify-between">
            <h3 class="font-display text-lg font-bold">${esc(c.full_name)} · ${esc(c.phone)}</h3>
            <button onclick="closeModal()" class="text-gray-400 hover:text-gray-700 text-xl leading-none">×</button>
          </div>
          <div class="p-6">
            <p class="text-sm text-gray-500 mb-4">${c.tickets.length} vé đã đặt · ${paid.length} vé đã thanh toán · Tổng chi tiêu <b>${formatVND(spent)}</b></p>
            <div class="overflow-x-auto">
              <table class="table-lux">
                <thead><tr><th>Mã vé</th><th>Tuyến</th><th>Khởi hành</th><th>Ghế</th><th>Tiền vé</th><th>Thanh toán</th><th>Trạng thái</th></tr></thead>
                <tbody>${c.tickets.map(t => `<tr>
                  <td class="font-mono text-gold">${esc(t.ticket_code)}</td>
                  <td>${esc(t.origin)} → ${esc(t.destination)}</td>
                  <td>${formatDateTime(t.departure_time)}</td>
                  <td>${esc(t.seat_codes.join(', '))}</td>
                  <td>${formatVND(t.total_price)}</td>
                  <td>${paymentStatusBadge(t.payment_status)}</td>
                  <td>${statusBadge(t.ticket_status)}</td></tr>`).join('') || '<tr><td colspan="7" class="text-center text-gray-400 py-6">Khách chưa đặt vé nào</td></tr>'}</tbody>
              </table>
            </div>
            <div class="pt-4"><button onclick="closeModal()" class="btn-outline-gold w-full">Đóng</button></div>
          </div>
        </div>
      </div>`;
  } catch (e) { toast(e.message, 'error'); }
}

// ===================== TỔNG QUAN & BÁO CÁO =====================
async function renderReports() {
  content(`<div class="skeleton h-40 w-full"></div>`);
  await renderReportsWithFilter();
}

const pct = (n) => `${Number(n || 0).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`;
const emptyRow = (cols) => `<tr><td colspan="${cols}" class="text-center text-gray-400 py-6">Không có dữ liệu</td></tr>`;

async function renderReportsWithFilter(from = '', to = '', routeId = '', tripId = '') {
  const q = new URLSearchParams();
  if (from) q.set('from', from);
  if (to) q.set('to', to);
  if (routeId) q.set('route_id', routeId);
  if (tripId) q.set('trip_id', tripId);
  let r, routes, routeTrips = [];
  try {
    [r, routes, routeTrips] = await Promise.all([
      api(`/reports/summary${q.toString() ? '?' + q : ''}`), api('/routes'),
      routeId ? api(`/trips?route_id=${encodeURIComponent(routeId)}`) : Promise.resolve([])
    ]);
  } catch (e) { toast(e.message, 'error'); return; }
  content(`
    <div class="card-lux p-5 mb-6 flex flex-wrap gap-3 items-end">
      <div><label class="text-xs font-semibold text-gray-500 uppercase">Từ ngày</label><input type="date" id="fromDate" value="${esc(from)}" class="input-lux mt-1"></div>
      <div><label class="text-xs font-semibold text-gray-500 uppercase">Đến ngày</label><input type="date" id="toDate" value="${esc(to)}" class="input-lux mt-1"></div>
      <div><label class="text-xs font-semibold text-gray-500 uppercase">Tuyến</label>
        <select id="routeFilter" onchange="onReportRouteChange()" class="input-lux mt-1">
          <option value="">Tất cả tuyến</option>
          ${routes.map(x => `<option value="${esc(x.id)}" ${x.id === routeId ? 'selected' : ''}>${esc(x.origin)} → ${esc(x.destination)}</option>`).join('')}
        </select></div>
      <div><label class="text-xs font-semibold text-gray-500 uppercase">Chuyến</label>
        <select id="tripFilter" class="input-lux mt-1" ${routeId ? '' : 'disabled'}>
          <option value="">${routeId ? 'Tất cả chuyến của tuyến' : 'Chọn tuyến để lọc theo chuyến'}</option>
          ${routeTrips.map(x => `<option value="${esc(x.id)}" ${x.id === tripId ? 'selected' : ''}>${esc(formatDateTime(x.departure_time))} · ${esc(x.plate_number)}</option>`).join('')}
        </select></div>
      <button onclick="applyReportFilter()" class="btn-gold">Lọc</button>
      <button onclick="renderReportsWithFilter()" class="btn-outline-gold">Xóa lọc</button>
    </div>
    <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
      ${statCard('Doanh thu', formatVND(r.revenue), '💰')}
      ${statCard('Vé đã bán', r.ticket_count, '🎫')}
      ${statCard('Ghế đã sử dụng', r.seats_used, '💺')}
      ${statCard('Số chuyến', r.total_trips, '🗓️')}
    </div>
    <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
      ${statCard('Vé đã hủy', r.cancelled_count, '❌')}
      ${statCard('Tỷ lệ lấp đầy ghế', pct(r.fill_rate), '📊')}
      ${statCard('Khách thường xuyên (≥ 2 vé)', r.frequent_customers, '⭐')}
      ${statCard('Tổng khách hàng', r.total_customers, '👥')}
    </div>
    <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
      ${statCard('Tổng xe', r.total_vehicles, '🚌')}
      ${statCard('Chờ xác nhận TT', r.pending_payments, '⏳')}
      ${statCard('Chờ hoàn tiền', r.pending_refunds, '💸')}
    </div>
    <p class="text-xs text-gray-400 mb-4">Doanh thu chỉ tính các vé "Đã thanh toán"; vé đã hoàn tiền được trừ. Vé đã hủy nhưng chưa/không được hoàn tiền vẫn tính vì nhà xe còn giữ khoản tiền đó. Số vé, doanh thu, vé hủy lọc theo <b>ngày đặt vé</b>; số chuyến, tỷ lệ lấp đầy, báo cáo theo chuyến và theo xe lọc theo <b>ngày khởi hành</b>. Tỷ lệ lấp đầy = ghế của vé còn hiệu lực đã thanh toán / tổng ghế của các chuyến (không tính chuyến đã hủy).</p>
    <div class="grid md:grid-cols-2 gap-6 mb-6">
      <div class="card-lux p-6 overflow-x-auto">
        <h3 class="font-display font-bold mb-4">Thống kê theo tuyến</h3>
        <table class="table-lux"><thead><tr><th>Tuyến</th><th>Chuyến</th><th>Vé bán</th><th>Vé hủy</th><th>Doanh thu</th></tr></thead>
        <tbody>${r.by_route.map(x => `<tr><td>${esc(x.origin)} → ${esc(x.destination)}</td><td>${x.trips}</td><td>${x.tickets}</td><td>${x.cancelled}</td><td>${formatVND(x.revenue)}</td></tr>`).join('') || emptyRow(5)}</tbody></table>
      </div>
      <div class="card-lux p-6 overflow-x-auto">
        <h3 class="font-display font-bold mb-4">Doanh thu theo ngày</h3>
        <table class="table-lux"><thead><tr><th>Ngày</th><th>Vé</th><th>Doanh thu</th></tr></thead>
        <tbody>${r.by_day.map(x => `<tr><td>${esc(x.day)}</td><td>${x.tickets}</td><td>${formatVND(x.revenue)}</td></tr>`).join('') || emptyRow(3)}</tbody></table>
      </div>
    </div>
    <div class="card-lux p-6 mb-6 overflow-x-auto">
      <h3 class="font-display font-bold mb-4">Doanh thu theo chuyến <span class="text-xs font-normal text-gray-400">(20 chuyến doanh thu cao nhất)</span></h3>
      <table class="table-lux"><thead><tr><th>Chuyến</th><th>Xe</th><th>Ghế bán / tổng</th><th>Lấp đầy</th><th>Vé hủy</th><th>Doanh thu</th></tr></thead>
      <tbody>${r.by_trip.map(x => `<tr>
        <td>${esc(x.origin)} → ${esc(x.destination)}<br><span class="text-xs text-gray-400">${formatDateTime(x.departure_time)} · ${statusBadge(x.status)}</span></td>
        <td>${esc(x.plate_number)}</td><td>${x.seats_sold} / ${x.seats_total}</td><td>${pct(x.fill_rate)}</td><td>${x.cancelled}</td><td>${formatVND(x.revenue)}</td></tr>`).join('') || emptyRow(6)}</tbody></table>
    </div>
    <div class="grid md:grid-cols-2 gap-6">
      <div class="card-lux p-6 overflow-x-auto">
        <h3 class="font-display font-bold mb-4">Mức độ sử dụng xe</h3>
        <table class="table-lux"><thead><tr><th>Xe</th><th>Số chuyến</th><th>Lấp đầy</th><th>Doanh thu</th></tr></thead>
        <tbody>${(r.by_vehicle || []).map(x => `<tr><td>${esc(x.plate_number)} <span class="text-xs text-gray-400">(${esc(x.vehicle_type)})</span></td><td>${x.trips}</td><td>${pct(x.fill_rate)}</td><td>${formatVND(x.revenue)}</td></tr>`).join('') || emptyRow(4)}</tbody></table>
      </div>
      <div class="card-lux p-6 overflow-x-auto">
        <h3 class="font-display font-bold mb-4">Khách hàng chi tiêu nhiều nhất</h3>
        <table class="table-lux"><thead><tr><th>Khách hàng</th><th>Số vé</th><th>Tổng chi tiêu</th></tr></thead>
        <tbody>${(r.top_customers || []).map(x => `<tr><td>${esc(x.full_name)} <span class="text-xs text-gray-400">(${esc(x.phone)})</span></td><td>${x.tickets}</td><td>${formatVND(x.spent)}</td></tr>`).join('') || emptyRow(3)}</tbody></table>
      </div>
    </div>
  `);
}

// Đổi tuyến thì danh sách chuyến của bộ lọc phải nạp lại theo tuyến mới
function onReportRouteChange() {
  renderReportsWithFilter(
    document.getElementById('fromDate').value, document.getElementById('toDate').value,
    document.getElementById('routeFilter').value, ''
  );
}

function applyReportFilter() {
  const from = document.getElementById('fromDate').value;
  const to = document.getElementById('toDate').value;
  const routeId = document.getElementById('routeFilter').value;
  const tripId = document.getElementById('tripFilter').value;
  if (from && to && from > to) { toast('Ngày bắt đầu không được sau ngày kết thúc', 'error'); return; }
  renderReportsWithFilter(from, to, routeId, tripId);
}

// ===================== ROUTER =====================
const RENDERERS = {
  vehicles: renderVehicles, drivers: renderDrivers,
  routes: renderRoutes, trips: renderTrips, tickets: renderTickets,
  customers: renderCustomers, reports: renderReports
};

// Mặc định vào trang Tổng quan (R30)
const initialView = window.location.hash.replace('#', '') || 'reports';
switchView(RENDERERS[initialView] ? initialView : 'reports');

// Tạo / bổ sung dữ liệu mẫu: xe, tài xế, tuyến và CHUYẾN XE (kèm sơ đồ ghế). Chạy: npm run seed
//
// Script an toàn khi chạy NHIỀU LẦN (idempotent): chỉ thêm những gì còn thiếu, không ghi đè hay nhân đôi dữ liệu thật.
//   - Xe (theo biển số), tài xế (theo số GPLX), tuyến (theo điểm đi + điểm đến) chưa có thì được thêm.
//   - Chuyến: với mỗi tuyến đang hoạt động, sinh các chuyến cho N ngày tới (và vài ngày vừa qua), bỏ qua chuyến
//     đã tồn tại (cùng tuyến + cùng giờ khởi hành). Xe / tài xế được xếp tự động, KHÔNG trùng lịch (cùng quy tắc
//     UC38: thời gian chạy + 60 phút quay vòng), chỉ dùng xe "Đang hoạt động" và tài xế "Đang làm việc".
//
// Tùy chọn (thêm sau dấu "--", ví dụ: npm run seed -- --days=30 --past=7):
//   --days=N         số ngày tới cần có chuyến, kể cả hôm nay (mặc định 14)
//   --past=N         số ngày đã qua cần có chuyến (trạng thái Đã hoàn thành), mặc định 3; 0 = không tạo chuyến quá khứ
//   --trips-only     chỉ sinh chuyến từ xe/tài xế/tuyến đang có, không thêm xe/tài xế/tuyến mẫu
//   --demo-tickets   tạo thêm một ít vé mẫu đủ các trạng thái (đã thanh toán, chờ xác nhận, hủy, hoàn tiền...)
require('dotenv').config();
const { v4: uuid } = require('uuid');
const db = require('./db');

const args = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => {
  const [k, v] = a.slice(2).split('=');
  return [k, v === undefined ? true : v];
}));
const PAST_DAYS = Math.max(0, parseInt(args.past ?? 3, 10) || 0);
const RESET_TRIPS = !!args.reset; // xóa các chuyến CHƯA có vé trước khi sinh lại (chuyến đã có vé được giữ nguyên làm lịch sử)
// --until=YYYY-MM-DD: sinh chuyến đến hết ngày đó (ưu tiên hơn --days). Mặc định 14 ngày tới.
const UNTIL = typeof args.until === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.until) ? args.until : null;
let DAYS = Math.max(1, parseInt(args.days ?? 14, 10) || 14); // được tính lại theo --until trong seedTrips()
const TRIPS_ONLY = !!args['trips-only'];
const DEMO_TICKETS = !!args['demo-tickets'];
const TURNAROUND_BUFFER_MINUTES = 60; // phải trùng với routes/trips.js (kiểm tra trùng lịch)

function generateSeatLayout(totalSeats, floors) {
  const codes = [];
  const perFloor = Math.ceil(totalSeats / floors);
  let remaining = totalSeats;
  for (let f = 1; f <= floors; f++) {
    const label = String.fromCharCode(64 + f);
    const count = Math.min(perFloor, remaining);
    for (let i = 1; i <= count; i++) codes.push({ seat_code: `${label}${i}`, floor: f });
    remaining -= count;
  }
  return codes;
}

// Chèn nhiều dòng trong ít câu lệnh nhất có thể (rất quan trọng khi database đặt ở xa trên mây)
async function bulkInsert(tx, table, columns, rows, chunk = 500) {
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    const placeholders = part.map(() => `(${columns.map(() => '?').join(',')})`).join(',');
    await tx.run(`INSERT INTO ${table} (${columns.join(',')}) VALUES ${placeholders}`, part.flat());
  }
}

// ===================== DỮ LIỆU DANH MỤC MẪU =====================
const vehicles = [
  { plate_number: '29B-123.45', vehicle_type: 'Giường nằm 34 chỗ', total_seats: 34, floors: 2, amenities: 'Wifi, Nước uống, Chăn gối, Điều hòa' },
  { plate_number: '29B-678.90', vehicle_type: 'Limousine 22 chỗ', total_seats: 22, floors: 1, amenities: 'Wifi, Cửa sổ view, Sạc USB, Điều hòa' },
  { plate_number: '30F-111.22', vehicle_type: 'Ghế ngồi 45 chỗ', total_seats: 45, floors: 1, amenities: 'Điều hòa, Wifi' },
  { plate_number: '29B-555.66', vehicle_type: 'Giường nằm cabin VIP 20 chỗ', total_seats: 20, floors: 2, amenities: 'Cabin riêng, Wifi, Nước uống, Sạc USB' },
  { plate_number: '30H-222.33', vehicle_type: 'Giường nằm 40 chỗ', total_seats: 40, floors: 2, amenities: 'Wifi, Nước uống, Điều hòa, Chăn gối' },
  { plate_number: '30K-777.44', vehicle_type: 'Limousine 20 chỗ', total_seats: 20, floors: 1, amenities: 'Cabin riêng, Wifi, Nước uống, Sạc USB' },
  { plate_number: '43B-888.99', vehicle_type: 'Limousine 24 chỗ', total_seats: 24, floors: 1, amenities: 'Wifi, Rèm che nắng, Nước uống, Điều hòa' },
  { plate_number: '43C-456.78', vehicle_type: 'Xe 16 chỗ', total_seats: 16, floors: 1, amenities: 'Điều hòa, Wifi' },
  { plate_number: '51B-135.79', vehicle_type: 'Giường nằm 38 chỗ', total_seats: 38, floors: 2, amenities: 'Wifi, Chăn gối, Nước uống, Điều hòa' },
  { plate_number: '51F-246.80', vehicle_type: 'Limousine 20 chỗ', total_seats: 20, floors: 1, amenities: 'Cabin riêng, Wifi, Sạc USB, Điều hòa' },
  { plate_number: '30B-369.25', vehicle_type: 'Giường nằm 36 chỗ', total_seats: 36, floors: 2, amenities: 'Wifi, Nước uống, Chăn gối, Điều hòa' },
  { plate_number: '29H-147.58', vehicle_type: 'Limousine 22 chỗ', total_seats: 22, floors: 1, amenities: 'Wifi, Sạc USB, Nước uống, Điều hòa' },
  { plate_number: '51G-258.36', vehicle_type: 'Ghế ngồi 29 chỗ', total_seats: 29, floors: 1, amenities: 'Điều hòa, Wifi' },
  { plate_number: '43A-963.74', vehicle_type: 'Giường nằm cabin VIP 20 chỗ', total_seats: 20, floors: 2, amenities: 'Cabin riêng, Wifi, Nước uống, Sạc USB' },
  { plate_number: '30E-852.41', vehicle_type: 'Giường nằm 34 chỗ', total_seats: 34, floors: 2, amenities: 'Wifi, Nước uống, Chăn gối, Điều hòa' },
  { plate_number: '51H-741.96', vehicle_type: 'Limousine 24 chỗ', total_seats: 24, floors: 1, amenities: 'Wifi, Rèm che nắng, Nước uống, Điều hòa' },
];

const drivers = [
  { full_name: 'Nguyễn Văn Hùng', phone: '0912345678', license_number: 'FE-123456', license_class: 'FC', experience_years: 12 },
  { full_name: 'Trần Văn Bình', phone: '0923456789', license_number: 'FE-234567', license_class: 'FC', experience_years: 8 },
  { full_name: 'Lê Văn Sơn', phone: '0934567890', license_number: 'FE-345678', license_class: 'FC', experience_years: 15 },
  { full_name: 'Phạm Văn Dũng', phone: '0945678901', license_number: 'FE-456789', license_class: 'FC', experience_years: 6 },
  { full_name: 'Hoàng Văn Long', phone: '0956789012', license_number: 'FE-567890', license_class: 'FC', experience_years: 10 },
  { full_name: 'Đặng Văn Tùng', phone: '0967890123', license_number: 'FE-678901', license_class: 'FC', experience_years: 9 },
  { full_name: 'Vũ Văn Hải', phone: '0978901234', license_number: 'FE-789012', license_class: 'FD', experience_years: 7 },
  { full_name: 'Bùi Văn Kiên', phone: '0989012345', license_number: 'FE-890123', license_class: 'FC', experience_years: 14 },
  { full_name: 'Ngô Văn Thắng', phone: '0901234567', license_number: 'FE-901234', license_class: 'FC', experience_years: 11 },
  { full_name: 'Đỗ Văn Cường', phone: '0902345678', license_number: 'FE-012345', license_class: 'FD', experience_years: 5 },
  { full_name: 'Lý Văn Phúc', phone: '0903456789', license_number: 'FE-112233', license_class: 'FC', experience_years: 13 },
  { full_name: 'Trịnh Văn Nam', phone: '0904567890', license_number: 'FE-223344', license_class: 'FC', experience_years: 9 },
  { full_name: 'Phan Văn Quý', phone: '0905678901', license_number: 'FE-334455', license_class: 'FC', experience_years: 16 },
  { full_name: 'Mai Văn Đạt', phone: '0906789012', license_number: 'FE-445566', license_class: 'FD', experience_years: 6 },
  { full_name: 'Dương Văn Khánh', phone: '0907890123', license_number: 'FE-556677', license_class: 'FC', experience_years: 8 },
  { full_name: 'Cao Văn Tuấn', phone: '0908901234', license_number: 'FE-667788', license_class: 'FC', experience_years: 10 },
  { full_name: 'Tạ Văn Mạnh', phone: '0909012345', license_number: 'FE-778899', license_class: 'FC', experience_years: 7 },
  { full_name: 'Hồ Văn Lộc', phone: '0911122233', license_number: 'FE-889900', license_class: 'FD', experience_years: 12 },
];

const S = (name, offset_minutes) => ({ name, offset_minutes });
const routes = [
  // --- Các tuyến gốc ---
  { origin: 'Hà Nội', destination: 'Sầm Sơn', stops: [S('Bến xe Giáp Bát', 0), S('Ninh Bình', 60)], distance_km: 165, duration_minutes: 180 },
  { origin: 'Hà Nội', destination: 'Cửa Lò', stops: [S('Bến xe Nước Ngầm', 0), S('Thanh Hóa', 120)], distance_km: 300, duration_minutes: 300 },
  { origin: 'Hà Nội', destination: 'Hải Phòng', stops: [S('Bến xe Mỹ Đình', 0)], distance_km: 120, duration_minutes: 120 },
  { origin: 'Sầm Sơn', destination: 'Hà Nội', stops: [S('Trung tâm Sầm Sơn', 0)], distance_km: 165, duration_minutes: 180 },
  { origin: 'Hà Nội', destination: 'Vinh', stops: [S('Bến xe Nước Ngầm', 0)], distance_km: 290, duration_minutes: 330 },
  { origin: 'Hà Nội', destination: 'Hạ Long', stops: [S('Bến xe Mỹ Đình', 0), S('Hải Dương', 60)], distance_km: 165, duration_minutes: 180 },
  { origin: 'Hà Nội', destination: 'Sa Pa', stops: [S('Bến xe Mỹ Đình', 0), S('Lào Cai', 300)], distance_km: 320, duration_minutes: 360 },
  { origin: 'Hà Nội', destination: 'Đà Nẵng', stops: [S('Bến xe Nước Ngầm', 0), S('Vinh', 240), S('Huế', 660)], distance_km: 760, duration_minutes: 780 },
  { origin: 'Đà Nẵng', destination: 'Hà Nội', stops: [S('Huế', 90), S('Vinh', 510)], distance_km: 760, duration_minutes: 780 },
  { origin: 'Hà Nội', destination: 'Huế', stops: [S('Bến xe Nước Ngầm', 0), S('Vinh', 240), S('Đồng Hới', 480)], distance_km: 660, duration_minutes: 660 },
  { origin: 'TP. Hồ Chí Minh', destination: 'Đà Lạt', stops: [S('Bến xe Miền Đông', 0), S('Bảo Lộc', 240)], distance_km: 300, duration_minutes: 360 },
  { origin: 'TP. Hồ Chí Minh', destination: 'Nha Trang', stops: [S('Bến xe Miền Đông', 0), S('Phan Thiết', 180)], distance_km: 430, duration_minutes: 480 },
  { origin: 'TP. Hồ Chí Minh', destination: 'Cần Thơ', stops: [S('Bến xe Miền Tây', 0)], distance_km: 170, duration_minutes: 210 },
  { origin: 'Đà Nẵng', destination: 'Hội An', stops: [], distance_km: 30, duration_minutes: 45 },
  // --- Bổ sung chiều về và tuyến mới (để mọi tuyến đều có chuyến hai chiều) ---
  { origin: 'Hải Phòng', destination: 'Hà Nội', stops: [S('Bến xe Lạc Long', 0)], distance_km: 120, duration_minutes: 120 },
  { origin: 'Vinh', destination: 'Hà Nội', stops: [S('Bến xe phía Bắc Vinh', 0)], distance_km: 290, duration_minutes: 330 },
  { origin: 'Hạ Long', destination: 'Hà Nội', stops: [S('Bến xe Bãi Cháy', 0), S('Hải Dương', 120)], distance_km: 165, duration_minutes: 180 },
  { origin: 'Sa Pa', destination: 'Hà Nội', stops: [S('Bến xe Sa Pa', 0), S('Lào Cai', 60)], distance_km: 320, duration_minutes: 360 },
  { origin: 'Cửa Lò', destination: 'Hà Nội', stops: [S('Bến xe Cửa Lò', 0), S('Thanh Hóa', 180)], distance_km: 300, duration_minutes: 300 },
  { origin: 'Huế', destination: 'Hà Nội', stops: [S('Bến xe phía Nam Huế', 0), S('Đồng Hới', 180), S('Vinh', 420)], distance_km: 660, duration_minutes: 660 },
  { origin: 'Đà Lạt', destination: 'TP. Hồ Chí Minh', stops: [S('Bến xe Đà Lạt', 0), S('Bảo Lộc', 120)], distance_km: 300, duration_minutes: 360 },
  { origin: 'Nha Trang', destination: 'TP. Hồ Chí Minh', stops: [S('Bến xe phía Nam Nha Trang', 0), S('Phan Thiết', 300)], distance_km: 430, duration_minutes: 480 },
  { origin: 'Cần Thơ', destination: 'TP. Hồ Chí Minh', stops: [S('Bến xe Cần Thơ', 0)], distance_km: 170, duration_minutes: 210 },
  { origin: 'Hội An', destination: 'Đà Nẵng', stops: [], distance_km: 30, duration_minutes: 45 },
  { origin: 'TP. Hồ Chí Minh', destination: 'Vũng Tàu', stops: [S('Bến xe Miền Đông', 0)], distance_km: 100, duration_minutes: 150 },
  { origin: 'Vũng Tàu', destination: 'TP. Hồ Chí Minh', stops: [S('Bến xe Vũng Tàu', 0)], distance_km: 100, duration_minutes: 150 },
];

// ===================== QUY TẮC SINH CHUYẾN =====================
// Phân loại xe để xếp loại xe hợp với độ dài tuyến (tuyến dài ưu tiên giường nằm, tuyến ngắn ưu tiên limousine / ghế ngồi)
function vehicleClass(v) {
  const t = (v.vehicle_type || '').toLowerCase();
  if (/vip|cabin/.test(t)) return 'vip';
  if (/giường/.test(t)) return 'sleeper';
  if (/limousine/.test(t)) return 'limo';
  return 'seat';
}
const PRICE_FACTOR = { sleeper: 1.0, vip: 1.3, limo: 1.2, seat: 0.85 };

function preferredClasses(durationMin) {
  if (durationMin >= 600) return ['sleeper', 'vip'];
  if (durationMin >= 300) return ['sleeper', 'vip', 'limo', 'seat'];
  if (durationMin >= 150) return ['limo', 'sleeper', 'seat', 'vip'];
  return ['limo', 'seat', 'vip', 'sleeper'];
}

// Khung giờ khởi hành theo độ dài tuyến (tuyến dài chạy buổi tối để đi đêm)
function slotsFor(durationMin) {
  if (durationMin <= 120) return ['07:00', '13:00', '18:00'];
  if (durationMin <= 240) return ['06:00', '12:30', '17:30'];
  if (durationMin <= 420) return ['06:30', '13:00', '21:00'];
  return ['07:00', '19:30'];
}

// ---- GIÁ VÉ THAM KHẢO THỊ TRƯỜNG (đồng / vé / chiều, mặt bằng 2025–2026) ----
// Nguồn tham khảo: bảng giá vé các hãng xe niêm yết trên MoMo, Vietnamtourism, Sun Paradise Land... Mỗi tuyến có 4 mức theo loại xe:
//   sleeper = xe giường nằm 34–40 chỗ, vip = giường nằm cabin đơn/đôi, limo = limousine 9–24 chỗ (giường/ghế massage), seat = ghế ngồi.
// Chiều đi và chiều về dùng chung một mức giá. Một số mức chỉ là ước lượng từ khoảng giá chung của tuyến (ghi "~").
const MARKET_PRICES = {
  'hà nội|sầm sơn':          { seat: 170000, sleeper: 200000, limo: 270000, vip: 300000 },
  'hà nội|cửa lò':           { seat: 250000, sleeper: 300000, limo: 380000, vip: 420000 }, // ~ ước lượng (Nghệ An: 200–700k)
  'hà nội|hải phòng':        { seat: 120000, sleeper: 150000, limo: 170000, vip: 220000 }, // ~ ước lượng (toàn tuyến 130–630k)
  'hà nội|vinh':             { seat: 230000, sleeper: 280000, limo: 350000, vip: 400000 }, // ~ ước lượng
  'hà nội|hạ long':          { seat: 180000, sleeper: 250000, limo: 260000, vip: 320000 },
  'hà nội|sa pa':            { seat: 260000, sleeper: 300000, limo: 380000, vip: 550000 },
  'hà nội|đà nẵng':          { seat: 380000, sleeper: 450000, limo: 550000, vip: 750000 },
  'hà nội|huế':              { seat: 360000, sleeper: 450000, limo: 520000, vip: 700000 },
  'tp. hồ chí minh|đà lạt':   { seat: 250000, sleeper: 300000, limo: 380000, vip: 700000 },
  'tp. hồ chí minh|nha trang': { seat: 230000, sleeper: 280000, limo: 330000, vip: 450000 },
  'tp. hồ chí minh|cần thơ':  { seat: 150000, sleeper: 170000, limo: 200000, vip: 280000 },
  'tp. hồ chí minh|vũng tàu': { seat: 140000, sleeper: 160000, limo: 200000, vip: 250000 },
  'đà nẵng|hội an':          { seat: 35000, sleeper: 60000, limo: 70000, vip: 90000 }
};
const priceKey = (a, b) => [a, b].map(x => x.toLowerCase()).sort().join('|');
const MARKET_INDEX = Object.fromEntries(Object.entries(MARKET_PRICES).map(([k, v]) => [k.split('|').sort().join('|'), v]));

// Cao điểm cuối năm: Noel (23–25/12) và Tết Dương lịch (30/12–31/12) giá tăng ~15%
function peakFactor(dateStr) {
  return ['2026-12-23', '2026-12-24', '2026-12-25', '2026-12-30', '2026-12-31'].includes(dateStr) ? 1.15 : 1;
}

// Giá vé = giá thị trường của tuyến theo loại xe (làm tròn 10.000đ; tuyến ngắn dưới 100.000đ làm tròn 5.000đ);
// tuyến chưa có trong bảng thì ước tính theo khoảng cách (~1.100đ/km) nhân hệ số loại xe
function estimatePrice(route, cls, dateStr) {
  const base = MARKET_INDEX[priceKey(route.origin, route.destination)];
  let price = base ? base[cls] : route.distance_km * 1100 * PRICE_FACTOR[cls];
  price *= peakFactor(dateStr || '');
  const step = price < 100000 ? 5000 : 10000;
  return Math.max(20000, Math.round(price / step) * step);
}

// Giờ địa phương (chuỗi "YYYY-MM-DDTHH:mm:ss") <-> mili-giây, không phụ thuộc múi giờ máy chủ
const toMs = (local) => new Date(local + 'Z').getTime();
const toLocal = (ms) => new Date(ms).toISOString().slice(0, 19);

async function ensureCatalog() {
  const have = {
    vehicles: new Set((await db.dbAll('SELECT plate_number FROM vehicles')).map(r => r.plate_number)),
    drivers: new Set((await db.dbAll('SELECT license_number FROM drivers')).map(r => r.license_number)),
    routes: new Set((await db.dbAll('SELECT origin, destination FROM routes')).map(r => `${r.origin.toLowerCase()}|${r.destination.toLowerCase()}`)),
  };
  const newVehicles = vehicles.filter(v => !have.vehicles.has(v.plate_number));
  const newDrivers = drivers.filter(d => !have.drivers.has(d.license_number));
  const newRoutes = routes.filter(r => !have.routes.has(`${r.origin.toLowerCase()}|${r.destination.toLowerCase()}`));

  await db.withTransaction(async (tx) => {
    await bulkInsert(tx, 'vehicles', ['id', 'plate_number', 'vehicle_type', 'total_seats', 'floors', 'status', 'amenities'],
      newVehicles.map(v => [uuid(), v.plate_number, v.vehicle_type, v.total_seats, v.floors, 'active', v.amenities]));
    await bulkInsert(tx, 'drivers', ['id', 'full_name', 'phone', 'license_number', 'license_class', 'experience_years', 'status', 'note'],
      newDrivers.map(d => [uuid(), d.full_name, d.phone, d.license_number, d.license_class, d.experience_years, 'active', 'Tài xế kinh nghiệm, lái xe an toàn']));
    await bulkInsert(tx, 'routes', ['id', 'origin', 'destination', 'stops', 'distance_km', 'duration_minutes', 'status'],
      newRoutes.map(r => [uuid(), r.origin, r.destination, JSON.stringify(r.stops), r.distance_km, r.duration_minutes, 'active']));
  });
  console.log(`✔ Danh mục: thêm ${newVehicles.length} xe, ${newDrivers.length} tài xế, ${newRoutes.length} tuyến (đã có sẵn thì bỏ qua).`);
}

// Chuyến tạo từ bản cũ chưa có giờ đến dự kiến (gioDenDuKien): bổ sung = giờ khởi hành + thời gian di chuyển của tuyến
async function backfillArrivalTimes() {
  const rows = await db.dbAll(`
    SELECT t.id, t.departure_time, r.duration_minutes
    FROM trips t JOIN routes r ON r.id = t.route_id
    WHERE t.arrival_time IS NULL AND r.duration_minutes IS NOT NULL`);
  if (rows.length === 0) return;
  const ids = rows.map(r => r.id);
  const arrivals = rows.map(r => toLocal(toMs(r.departure_time) + r.duration_minutes * 60000));
  await db.dbRun(`UPDATE trips t SET arrival_time = x.a FROM (SELECT unnest(?::text[]) AS id, unnest(?::text[]) AS a) x WHERE t.id = x.id`, [ids, arrivals]);
  console.log(`✔ Đã bổ sung giờ đến dự kiến cho ${rows.length} chuyến cũ chưa có.`);
}

// Xóa các chuyến chưa có vé nào (ghế xóa theo do ON DELETE CASCADE). Chuyến đã có vé được giữ lại để không mất lịch sử đặt vé (BR10).
async function resetTrips() {
  const r = await db.dbRun(`DELETE FROM trips WHERE NOT EXISTS (SELECT 1 FROM tickets WHERE tickets.trip_id = trips.id)`);
  const kept = await db.dbGet(`SELECT COUNT(*)::int AS n FROM trips`);
  console.log(`✔ Đã xóa các chuyến chưa có vé (${r && r.changes != null ? r.changes : '?'} chuyến). Giữ lại ${kept.n} chuyến đã có vé.`);
}

async function seedTrips() {
  const vList = await db.dbAll(`SELECT * FROM vehicles WHERE status = 'active' ORDER BY plate_number`);
  const dList = await db.dbAll(`SELECT * FROM drivers WHERE status = 'active' ORDER BY license_number`);
  const rList = await db.dbAll(`SELECT * FROM routes WHERE status = 'active' AND duration_minutes IS NOT NULL AND distance_km IS NOT NULL ORDER BY origin, destination`);
  if (vList.length === 0 || rList.length === 0) {
    console.log('Chưa có xe hoặc tuyến đang hoạt động nên không thể sinh chuyến. Hãy chạy lại không kèm --trips-only.');
    return { tripRows: [], tripMeta: [] };
  }

  // Lịch bận hiện có của từng xe / tài xế (từ các chuyến đã tồn tại) để không xếp trùng
  const busy = { v: new Map(), d: new Map() };
  const addBusy = (kind, id, startMs, endMs) => {
    if (!id) return;
    if (!busy[kind].has(id)) busy[kind].set(id, []);
    busy[kind].get(id).push([startMs, endMs]);
  };
  const isFree = (kind, id, startMs, endMs) => !(busy[kind].get(id) || []).some(([s, e]) => startMs < e && s < endMs);

  const existing = await db.dbAll(`
    SELECT t.route_id, t.vehicle_id, t.driver_id, t.departure_time, r.duration_minutes
    FROM trips t JOIN routes r ON r.id = t.route_id WHERE t.status != 'cancelled'`);
  const existingKeys = new Set();
  for (const t of existing) {
    existingKeys.add(`${t.route_id}|${t.departure_time.slice(0, 16)}`);
    const s = toMs(t.departure_time);
    const e = s + ((t.duration_minutes || 180) + TURNAROUND_BUFFER_MINUTES) * 60000;
    addBusy('v', t.vehicle_id, s, e);
    addBusy('d', t.driver_id, s, e);
  }

  const nowLocal = toLocal(Date.now() + 7 * 3600 * 1000); // giờ Việt Nam (UTC+7)
  const todayMs = toMs(nowLocal.slice(0, 10) + 'T00:00:00');
  if (UNTIL) DAYS = Math.max(1, Math.round((toMs(UNTIL + 'T00:00:00') - todayMs) / 86400000) + 1); // gồm cả ngày UNTIL
  const usage = { v: new Map(), d: new Map() }; // đếm số chuyến đã xếp để chia đều xe / tài xế
  const bump = (kind, id) => usage[kind].set(id, (usage[kind].get(id) || 0) + 1);

  const tripRows = [];
  const tripMeta = [];
  let skippedNoResource = 0;

  for (let day = -PAST_DAYS; day < DAYS; day++) {
    const dateStr = toLocal(todayMs + day * 86400000).slice(0, 10);
    rList.forEach((route, rIdx) => {
      slotsFor(route.duration_minutes).forEach((slot, sIdx) => {
        if ((rIdx + sIdx + day + PAST_DAYS) % 3 === 2) return; // thưa bớt ~1/3 số chuyến cho gọn, vẫn đủ chuyến mỗi tuyến
        const dep = `${dateStr}T${slot}:00`;
        if (dep < nowLocal && PAST_DAYS === 0) return; // không tạo chuyến đã qua giờ khi không yêu cầu chuyến quá khứ
        if (existingKeys.has(`${route.id}|${dep.slice(0, 16)}`)) return; // chuyến đã tồn tại

        const startMs = toMs(dep);
        const endMs = startMs + (route.duration_minutes + TURNAROUND_BUFFER_MINUTES) * 60000;
        const order = preferredClasses(route.duration_minutes);

        const vehicle = [...vList]
          .filter(v => isFree('v', v.id, startMs, endMs))
          .sort((a, b) => (order.indexOf(vehicleClass(a)) - order.indexOf(vehicleClass(b))) || ((usage.v.get(a.id) || 0) - (usage.v.get(b.id) || 0)))[0];
        const driver = [...dList]
          .filter(d => isFree('d', d.id, startMs, endMs))
          .sort((a, b) => ((usage.d.get(a.id) || 0) - (usage.d.get(b.id) || 0)))[0];
        if (!vehicle || !driver) { skippedNoResource++; return; }

        addBusy('v', vehicle.id, startMs, endMs); addBusy('d', driver.id, startMs, endMs);
        bump('v', vehicle.id); bump('d', driver.id);

        const arrival = toLocal(startMs + route.duration_minutes * 60000);
        // Chuyến đã qua giờ: "Đã hoàn thành" nếu đã đến nơi, "Đã khởi hành" nếu đang chạy; còn lại "Đã lên lịch"
        const status = dep > nowLocal ? 'scheduled' : (arrival < nowLocal ? 'completed' : 'departed');
        const id = uuid();
        const price = estimatePrice(route, vehicleClass(vehicle), dateStr);
        tripRows.push([id, route.id, vehicle.id, driver.id, dep, arrival, price, status]);
        tripMeta.push({ id, status, vehicle, route, dep, price });
      });
    });
  }

  const seatRows = [];
  for (const m of tripMeta) {
    for (const s of generateSeatLayout(m.vehicle.total_seats, m.vehicle.floors)) {
      seatRows.push([uuid(), m.id, s.seat_code, s.floor, 'available']);
    }
  }

  await db.withTransaction(async (tx) => {
    await bulkInsert(tx, 'trips', ['id', 'route_id', 'vehicle_id', 'driver_id', 'departure_time', 'arrival_time', 'price', 'status'], tripRows);
    await bulkInsert(tx, 'seats', ['id', 'trip_id', 'seat_code', 'floor', 'status'], seatRows, 1000);
  });

  const byStatus = tripMeta.reduce((a, m) => ((a[m.status] = (a[m.status] || 0) + 1), a), {});
  console.log(`✔ Chuyến: đã thêm ${tripRows.length} chuyến (${Object.entries(byStatus).map(([k, v]) => `${k}: ${v}`).join(', ') || 'không có'}) cho ${rList.length} tuyến, ${seatRows.length} ghế.` +
    (skippedNoResource ? ` Bỏ qua ${skippedNoResource} khung giờ vì hết xe/tài xế rảnh.` : ''));
  return { tripRows, tripMeta };
}

// ===================== VÉ MẪU (tùy chọn) =====================
// Sinh vé theo ĐÚNG luồng của hệ thống: ghế "Đã đặt" khi vé "Đã thanh toán"; ghế "Đang giữ" (tạm dừng hạn giữ) khi vé "Chờ xác nhận";
// vé hủy thì ghế trả về "Trống". Vé không gắn tài khoản (khách đặt không đăng nhập) để không phụ thuộc người dùng nào.
async function seedDemoTickets(tripMeta) {
  const names = ['Nguyễn Thị Lan', 'Trần Minh Quân', 'Lê Hoàng Anh', 'Phạm Thu Hà', 'Vũ Đức Thành', 'Đặng Khánh Linh', 'Bùi Quốc Bảo', 'Hoàng Mai Phương', 'Ngô Gia Huy', 'Đỗ Thùy Dương'];
  const methods = ['cash', 'bank_transfer', 'e_wallet'];
  let seed = 20260101; // bộ sinh số ngẫu nhiên cố định để mỗi lần chạy cho kết quả giống nhau
  const rnd = (n) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed % n; };
  const nowMs = Date.now();

  const tickets = []; const seatOps = [];
  tripMeta.forEach((m, i) => {
    if (i % 4 !== 0) return;
    const all = generateSeatLayout(m.vehicle.total_seats, m.vehicle.floors).map(s => s.seat_code);
    // Kịch bản vé theo trạng thái chuyến
    const plans = m.status === 'scheduled'
      ? ['paid', 'paid', 'pending', 'refund_pending', 'refunded', 'refund_rejected', 'expired'].slice(0, 2 + rnd(6))
      : ['paid', 'paid', 'paid'].slice(0, 1 + rnd(3));
    let cursor = rnd(all.length);
    for (const plan of plans) {
      const n = 1 + rnd(3);
      const seats = Array.from({ length: n }, (_, k) => all[(cursor + k) % all.length]);
      cursor += n;
      const depMs = new Date(m.dep + 'Z').getTime() - 7 * 3600 * 1000;
      const createdMs = Math.min(nowMs - (1 + rnd(48)) * 3600000, depMs - 2 * 3600000);
      const phone = `09${String(10000000 + rnd(89999999)).slice(0, 8)}`;
      const t = {
        id: uuid(), code: `HL${String(100000 + rnd(899999))}${Math.random().toString(36).substring(2, 7).toUpperCase()}`,
        trip: m, seats, phone, name: names[rnd(names.length)], method: methods[rnd(3)], createdAt: new Date(createdMs).toISOString(),
        pay: 'unpaid', ticket: 'confirmed', refund: 'none', reason: null, seatStatus: null
      };
      if (plan === 'paid') { t.pay = 'paid'; t.seatStatus = 'booked'; }
      if (plan === 'pending') { t.pay = 'pending'; t.seatStatus = 'held'; }
      if (plan === 'refund_pending') { t.pay = 'paid'; t.ticket = 'cancelled'; t.refund = 'pending'; t.reason = 'Thay đổi kế hoạch cá nhân'; }
      if (plan === 'refunded') { t.pay = 'refunded'; t.ticket = 'cancelled'; t.refund = 'refunded'; t.reason = 'Có việc đột xuất'; }
      if (plan === 'refund_rejected') { t.pay = 'paid'; t.ticket = 'cancelled'; t.refund = 'rejected'; t.reason = 'Hủy sát giờ khởi hành'; }
      if (plan === 'expired') { t.ticket = 'cancelled'; t.reason = 'hold_expired'; }
      tickets.push(t);
      if (t.seatStatus) seatOps.push({ tripId: m.id, seats, status: t.seatStatus });
    }
  });

  await db.withTransaction(async (tx) => {
    await bulkInsert(tx, 'tickets',
      ['id', 'ticket_code', 'trip_id', 'user_id', 'passenger_name', 'passenger_phone', 'pickup_point', 'dropoff_point', 'seat_codes',
        'total_price', 'payment_method', 'payment_status', 'ticket_status', 'refund_status', 'cancel_reason', 'created_at'],
      tickets.map(t => [t.id, t.code, t.trip.id, null, t.name, t.phone, t.trip.route.origin, t.trip.route.destination, JSON.stringify(t.seats),
        t.seats.length * t.trip.price, t.method, t.pay, t.ticket, t.refund, t.reason, t.createdAt]), 200);
    for (const op of seatOps) {
      await tx.run(`UPDATE seats SET status = ?, hold_expires_at = NULL WHERE trip_id = ? AND seat_code = ANY(?::text[])`, [op.status, op.tripId, op.seats]);
    }
  });
  console.log(`✔ Vé mẫu: đã thêm ${tickets.length} vé (đủ các trạng thái thanh toán / hoàn tiền).`);
}

async function main() {
  await db.init();
  if (!TRIPS_ONLY) await ensureCatalog();
  if (RESET_TRIPS) await resetTrips();
  await backfillArrivalTimes();
  const { tripRows, tripMeta } = await seedTrips();
  if (DEMO_TICKETS && tripMeta.length > 0) await seedDemoTickets(tripMeta);
}

main()
  .then(() => db.pool.end())
  .catch((e) => { console.error('❌ Lỗi khi tạo dữ liệu mẫu:', e); process.exit(1); });

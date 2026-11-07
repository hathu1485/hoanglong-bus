const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const { v4: uuid } = require('uuid');

if (!process.env.DATABASE_URL) {
  console.error('❌ Thiếu biến môi trường DATABASE_URL. Vui lòng tạo file backend/.env với nội dung:');
  console.error('   DATABASE_URL=postgres://user:password@host:5432/dbname');
  console.error('   Xem hướng dẫn lấy chuỗi kết nối từ Supabase/Neon trong README.md');
  process.exit(1);
}

// Supabase/Neon yêu cầu kết nối SSL; máy local (localhost/127.0.0.1) thì không cần.
// Có thể ép buộc qua biến môi trường PGSSL=require hoặc PGSSL=disable nếu cần.
function resolveSsl() {
  if (process.env.PGSSL === 'disable') return false;
  if (process.env.PGSSL === 'require') return { rejectUnauthorized: false };
  const isLocal = /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL);
  return isLocal ? false : { rejectUnauthorized: false };
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: resolveSsl()
});

pool.on('error', (err) => {
  console.error('Lỗi kết nối PostgreSQL ngoài ý muốn (pool):', err.message);
});

// Chuyển các dấu "?" (kiểu SQLite quen thuộc) thành "$1, $2..." (kiểu PostgreSQL)
// theo đúng thứ tự xuất hiện — giúp giữ nguyên phần lớn câu SQL đã viết trước đó.
function toPgPlaceholders(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

async function dbAll(sql, params = []) {
  const res = await pool.query(toPgPlaceholders(sql), params);
  return res.rows;
}

async function dbGet(sql, params = []) {
  const res = await pool.query(toPgPlaceholders(sql), params);
  return res.rows[0];
}

async function dbRun(sql, params = []) {
  const res = await pool.query(toPgPlaceholders(sql), params);
  return { changes: res.rowCount, rows: res.rows };
}

// Chạy nhiều câu lệnh trong CÙNG MỘT giao dịch (transaction) — bắt buộc cho các thao tác
// phải "tất cả hoặc không gì cả" (vd: đặt vé phải vừa khóa ghế vừa tạo vé, không được nửa chừng).
// Dùng: await withTransaction(async (tx) => { await tx.run(...); await tx.get(...); });
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const tx = {
      all: async (sql, params = []) => (await client.query(toPgPlaceholders(sql), params)).rows,
      get: async (sql, params = []) => (await client.query(toPgPlaceholders(sql), params)).rows[0],
      run: async (sql, params = []) => {
        const res = await client.query(toPgPlaceholders(sql), params);
        return { changes: res.rowCount, rows: res.rows };
      }
    };
    const result = await fn(tx);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  email TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer',
  reset_otp_hash TEXT,
  reset_otp_expires TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS vehicles (
  id TEXT PRIMARY KEY,
  plate_number TEXT UNIQUE NOT NULL,
  vehicle_type TEXT NOT NULL,
  total_seats INTEGER NOT NULL,
  floors INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  amenities TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS drivers (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  license_number TEXT NOT NULL,
  license_class TEXT,
  experience_years INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS routes (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  destination TEXT NOT NULL,
  stops TEXT,
  distance_km DOUBLE PRECISION,
  duration_minutes INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trips (
  id TEXT PRIMARY KEY,
  route_id TEXT NOT NULL REFERENCES routes(id),
  vehicle_id TEXT NOT NULL REFERENCES vehicles(id),
  driver_id TEXT REFERENCES drivers(id),
  departure_time TEXT NOT NULL,
  arrival_time TEXT,
  price DOUBLE PRECISION NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS seats (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  seat_code TEXT NOT NULL,
  floor INTEGER DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'available',
  hold_expires_at TIMESTAMPTZ,
  hold_token TEXT,
  UNIQUE(trip_id, seat_code)
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  ticket_code TEXT UNIQUE NOT NULL,
  trip_id TEXT NOT NULL REFERENCES trips(id),
  user_id TEXT REFERENCES users(id),
  passenger_name TEXT NOT NULL,
  passenger_phone TEXT NOT NULL,
  passenger_email TEXT,
  pickup_point TEXT,
  dropoff_point TEXT,
  seat_codes TEXT NOT NULL,
  total_price DOUBLE PRECISION NOT NULL,
  payment_method TEXT DEFAULT 'cash',
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  ticket_status TEXT NOT NULL DEFAULT 'confirmed',
  refund_status TEXT NOT NULL DEFAULT 'none',
  cancel_reason TEXT,
  payment_deadline TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Các cột đánh chỉ mục theo đặc tả thuộc tính (mục 2.7.3 của tài liệu thiết kế)
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_vehicles_status ON vehicles(status);
CREATE INDEX IF NOT EXISTS idx_drivers_status ON drivers(status);
CREATE INDEX IF NOT EXISTS idx_routes_origin_dest ON routes(origin, destination);
CREATE INDEX IF NOT EXISTS idx_trips_departure ON trips(departure_time);
CREATE INDEX IF NOT EXISTS idx_trips_status ON trips(status);
CREATE INDEX IF NOT EXISTS idx_seats_status ON seats(status);
CREATE INDEX IF NOT EXISTS idx_seats_hold ON seats(hold_expires_at);
CREATE INDEX IF NOT EXISTS idx_tickets_phone ON tickets(passenger_phone);
CREATE INDEX IF NOT EXISTS idx_tickets_payment ON tickets(payment_status);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(ticket_status);
CREATE INDEX IF NOT EXISTS idx_tickets_created ON tickets(created_at);
`;

async function ensureColumn(table, column, definition) {
  // Postgres 9.6+ hỗ trợ thẳng IF NOT EXISTS, không cần kiểm tra thủ công như SQLite
  await pool.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
}

// Ràng buộc toàn vẹn theo từ điển dữ liệu (mục 3.3.3 PTTKHT). Chạy lặp lại an toàn (idempotent).
// Dùng NOT VALID để không làm hỏng database cũ đã có dữ liệu lệch; ràng buộc vẫn áp dụng cho dữ liệu mới.
const CHECKS = [
  ['users', 'chk_users_role', `role IN ('customer','admin')`],
  ['users', 'chk_users_otp_pair', `(reset_otp_hash IS NULL) = (reset_otp_expires IS NULL)`],
  ['vehicles', 'chk_vehicles_status', `status IN ('active','maintenance','inactive')`],
  ['vehicles', 'chk_vehicles_seats', `total_seats > 0`],
  ['vehicles', 'chk_vehicles_floors', `floors IN (1,2)`],
  ['drivers', 'chk_drivers_status', `status IN ('active','on_leave','inactive')`],
  ['drivers', 'chk_drivers_exp', `experience_years IS NULL OR experience_years >= 0`],
  ['routes', 'chk_routes_status', `status IN ('active','inactive')`],
  ['routes', 'chk_routes_distance', `distance_km IS NULL OR distance_km >= 0`],
  ['routes', 'chk_routes_duration', `duration_minutes IS NULL OR duration_minutes >= 0`],
  ['trips', 'chk_trips_status', `status IN ('scheduled','departed','completed','cancelled')`],
  ['trips', 'chk_trips_price', `price >= 0`],
  ['seats', 'chk_seats_status', `status IN ('available','held','booked','locked')`],
  ['tickets', 'chk_tickets_method', `payment_method IN ('cash','bank_transfer','e_wallet')`],
  ['tickets', 'chk_tickets_pay_status', `payment_status IN ('unpaid','pending','paid','failed','refunded')`],
  ['tickets', 'chk_tickets_status', `ticket_status IN ('confirmed','cancelled')`],
  ['tickets', 'chk_tickets_refund', `refund_status IN ('none','pending','refunded','rejected')`],
  ['tickets', 'chk_tickets_total', `total_price >= 0`]
];

const INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_trips_route ON trips(route_id)',
  'CREATE INDEX IF NOT EXISTS idx_trips_vehicle ON trips(vehicle_id)',
  'CREATE INDEX IF NOT EXISTS idx_trips_driver ON trips(driver_id)',
  'CREATE INDEX IF NOT EXISTS idx_tickets_trip ON tickets(trip_id)',
  'CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(user_id)',
  // Chỉ mục một phần: chỉ ghế đang giữ mới cần quét để nhả ghế quá hạn
  `CREATE INDEX IF NOT EXISTS idx_seats_hold_partial ON seats(hold_expires_at) WHERE status = 'held'`,
  // Vé còn đang chờ hết hạn thanh toán (job UC24 quét mỗi phút)
  `CREATE INDEX IF NOT EXISTS idx_tickets_deadline ON tickets(payment_deadline) WHERE payment_deadline IS NOT NULL`
];

async function ensureIntegrity() {
  // payment_method: bắt buộc có giá trị (NN) theo từ điển dữ liệu
  await pool.query(`UPDATE tickets SET payment_method = 'cash' WHERE payment_method IS NULL`);
  await pool.query(`ALTER TABLE tickets ALTER COLUMN payment_method SET DEFAULT 'cash'`);
  await pool.query(`ALTER TABLE tickets ALTER COLUMN payment_method SET NOT NULL`);
  for (const [table, name, expr] of CHECKS) {
    try {
      const exists = await pool.query(`SELECT 1 FROM pg_constraint WHERE conname = $1`, [name]);
      if (exists.rowCount === 0) await pool.query(`ALTER TABLE ${table} ADD CONSTRAINT ${name} CHECK (${expr}) NOT VALID`);
    } catch (e) {
      console.warn(`⚠ Không thêm được ràng buộc ${name}: ${e.message}`);
    }
  }
  for (const sql of INDEXES) {
    try { await pool.query(sql); } catch (e) { console.warn(`⚠ Không tạo được chỉ mục: ${e.message}`); }
  }
  // Số GPLX duy nhất (nếu dữ liệu cũ đang trùng thì bỏ qua và cảnh báo, ứng dụng vẫn kiểm tra trùng ở tầng API)
  try { await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS uq_drivers_license ON drivers(license_number)'); }
  catch (e) { console.warn(`⚠ Không tạo được ràng buộc duy nhất cho số GPLX (dữ liệu cũ đang trùng?): ${e.message}`); }
}

async function seedAdmin() {
  const existing = await dbGet('SELECT id FROM users WHERE role = ?', ['admin']);
  if (existing) return;

  const phone = process.env.ADMIN_PHONE || '0900000000';
  let password = process.env.ADMIN_PASSWORD;
  let generated = false;
  if (!password) {
    if (process.env.NODE_ENV === 'production') {
      // Không bao giờ dùng mật khẩu mặc định khi chạy thật: tự sinh mật khẩu ngẫu nhiên và in ra log MỘT LẦN
      password = require('crypto').randomBytes(9).toString('base64url');
      generated = true;
    } else {
      password = 'admin123'; // tiện lợi khi phát triển trên máy cá nhân
    }
  }
  const hash = bcrypt.hashSync(password, 10);
  await dbRun(
    `INSERT INTO users (id, full_name, phone, email, password_hash, role) VALUES (?,?,?,?,?,?)`,
    [uuid(), 'Quản trị viên Hoàng Long', phone, 'admin@hoanglongbus.vn', hash, 'admin']
  );
  if (generated) {
    console.log('════════════════════════════════════════════════════════');
    console.log('✔ Đã tạo tài khoản admin. HÃY LƯU LẠI thông tin đăng nhập này (chỉ hiện 1 lần):');
    console.log(`   SĐT: ${phone}   |   Mật khẩu: ${password}`);
    console.log('   Sau khi đăng nhập, vào "Tài khoản của tôi" để đổi mật khẩu.');
    console.log('════════════════════════════════════════════════════════');
  } else {
    console.log(`✔ Đã tạo tài khoản admin: ${phone} / ${process.env.ADMIN_PASSWORD ? '(mật khẩu từ ADMIN_PASSWORD)' : password}`);
  }
}

let initialized = false;
async function init() {
  if (initialized) return;
  await pool.query(SCHEMA_SQL);
  // Các cột bổ sung theo thời gian (an toàn cho database đã tồn tại từ trước)
  await ensureColumn('users', 'reset_otp_hash', 'TEXT');
  await ensureColumn('users', 'reset_otp_expires', 'TIMESTAMPTZ');
  await ensureColumn('tickets', 'refund_status', `TEXT NOT NULL DEFAULT 'none'`);
  await ensureColumn('tickets', 'cancel_reason', 'TEXT');
  // Bổ sung theo tài liệu thiết kế: hạn thanh toán của vé (10 phút), token chủ giữ ghế, trạng thái tuyến (xóa mềm BR09)
  await ensureColumn('tickets', 'payment_deadline', 'TIMESTAMPTZ');
  await ensureColumn('seats', 'hold_token', 'TEXT');
  await ensureColumn('routes', 'status', `TEXT NOT NULL DEFAULT 'active'`);
  // NFR12 — truy vết giao dịch: thời điểm và người xử lý các thay đổi trạng thái quan trọng của vé
  await ensureColumn('users', 'reset_otp_attempts', 'INTEGER NOT NULL DEFAULT 0');
  await ensureColumn('tickets', 'payment_submitted_at', 'TIMESTAMPTZ');
  await ensureColumn('tickets', 'payment_confirmed_at', 'TIMESTAMPTZ');
  await ensureColumn('tickets', 'payment_confirmed_by', 'TEXT');
  await ensureColumn('tickets', 'payment_rejected_at', 'TIMESTAMPTZ');
  await ensureColumn('tickets', 'cancelled_at', 'TIMESTAMPTZ');
  await ensureColumn('tickets', 'refund_requested_at', 'TIMESTAMPTZ');
  await ensureColumn('tickets', 'refund_processed_at', 'TIMESTAMPTZ');
  // Tài khoản ngân hàng của khách để nhà xe hoàn tiền khi hủy vé
  await ensureColumn('tickets', 'refund_bank_name', 'TEXT');
  await ensureColumn('tickets', 'refund_bank_account', 'TEXT');
  await ensureColumn('tickets', 'refund_account_holder', 'TEXT');
  await ensureColumn('tickets', 'refund_processed_by', 'TEXT');
  await ensureIntegrity();
  await seedAdmin();
  initialized = true;
  console.log('✔ Đã kết nối PostgreSQL và khởi tạo schema thành công');
}

module.exports = { pool, dbGet, dbAll, dbRun, withTransaction, init };

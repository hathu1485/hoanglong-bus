# 🚌 Hoàng Long — Hệ thống quản lý & đặt vé xe khách trực tuyến

Full-stack: **Node.js + Express + PostgreSQL** (backend) và **HTML/JS thuần + Tailwind** (frontend).

> **Phiên bản này dùng PostgreSQL** (Supabase/Neon hoặc PostgreSQL cài trên máy), thay cho SQLite ở các bản trước — để nhiều người ở nhiều mạng/nhiều nơi khác nhau có thể cùng dùng chung một dữ liệu duy nhất khi triển khai lên internet.

## 📁 Cấu trúc dự án
```
hoanglong-bus/
├── backend/
│   ├── server.js         # Điểm khởi động, cũng phục vụ luôn frontend tĩnh
│   ├── db.js             # Kết nối PostgreSQL, tạo schema, tự thêm cột mới, seed admin
│   ├── seed.js           # Script tạo dữ liệu mẫu (xe, tài xế, tuyến, chuyến)
│   ├── backup.js         # Script sao lưu database (npm run backup)
│   ├── routes/           # vehicles, drivers, routes_, trips, seats, tickets, customers, reports, auth
│   ├── middleware/auth.js
│   ├── jobs/expireTickets.js  # Tự động hủy vé chưa hoàn tất thanh toán quá 10 phút, nhả ghế hết hạn giữ
│   └── utils/{mailer,time}.js
└── frontend/
    ├── index.html, trip.html, my-tickets.html, admin.html...
    ├── js/{common,admin}.js
    └── css/style.css
```

## 🚀 Chạy trên máy cá nhân (để thử/phát triển)

Cần có PostgreSQL — cách nhanh nhất là chạy tạm bằng Docker (không cần cài gì lên máy):
```bash
docker run --name hoanglong-db -e POSTGRES_PASSWORD=postgres123 -e POSTGRES_DB=hoanglong -p 5432:5432 -d postgres:16
```
Nếu không dùng Docker, cài PostgreSQL trực tiếp (Windows: tải tại postgresql.org; Mac: `brew install postgresql`).

Rồi chạy backend:
```bash
cd backend
npm install
cp .env .env.local   # hoặc sửa thẳng file .env, đảm bảo DATABASE_URL trỏ đúng database ở trên
npm run seed          # (tùy chọn) tạo / BỔ SUNG dữ liệu mẫu: 16 xe, 18 tài xế, 26 tuyến (2 chiều), chuyến 3 ngày qua + 14 ngày tới
                      # chạy lại nhiều lần an toàn (chỉ thêm phần còn thiếu, không nhân đôi, không trùng lịch xe/tài xế)
npm run seed -- --days=30 --past=7   # sinh chuyến cho 30 ngày tới và 7 ngày vừa qua
npm run reseed         # DỌN chuyến cũ chưa có vé + sinh lại chuyến từ hôm nay đến 31/12/2026, giá vé theo mặt bằng thị trường (xem MARKET_PRICES trong seed.js)
npm run seed:trips    # chỉ sinh thêm chuyến từ xe/tài xế/tuyến ĐANG CÓ trong database (không thêm xe/tài xế/tuyến mẫu)
npm run seed:demo     # như seed, kèm một ít vé mẫu đủ trạng thái (đã thanh toán, chờ xác nhận, hủy, hoàn tiền...)
npm start
```
Mở `http://localhost:3000`.

### 🔑 Tài khoản admin mặc định
- SĐT: `0900000000` — Mật khẩu: `admin123`
- Đây là mặc định khi **không** đặt `NODE_ENV=production`. Khi triển khai thật (xem bên dưới), hệ thống **tự sinh mật khẩu ngẫu nhiên** và chỉ in ra log server đúng 1 lần — hãy lưu lại ngay và đổi mật khẩu sau khi đăng nhập lần đầu.

---

## 🌐 Triển khai lên internet thật (dùng được từ mọi mạng Wifi)

Gồm 2 phần: **(1)** một database PostgreSQL trên mây, **(2)** một nơi chạy code Node.js — cả 2 đều có gói miễn phí đủ dùng để bắt đầu.

### Bước 1 — Tạo database PostgreSQL miễn phí (chọn 1 trong 2)

**Supabase** (khuyến nghị, dễ dùng):
1. Vào [supabase.com](https://supabase.com) → tạo tài khoản → "New Project"
2. Đặt tên project, đặt mật khẩu database (nhớ lưu lại)
3. Vào **Project Settings → Database → Connection string → URI**, copy chuỗi dạng:
   `postgresql://postgres:[YOUR-PASSWORD]@db.xxxxxxxxxxxx.supabase.co:5432/postgres`
4. Thay `[YOUR-PASSWORD]` bằng mật khẩu bạn đã đặt

**Neon** (thay thế, cũng miễn phí):
1. Vào [neon.tech](https://neon.tech) → tạo tài khoản → "Create a project"
2. Vào **Dashboard → Connection string**, copy chuỗi tương tự (Neon tự kèm sẵn `?sslmode=require`)

### Bước 2 — Đưa code lên GitHub

Nếu bạn chưa quen Git, cách đơn giản nhất: vào [github.com](https://github.com) → New repository → dùng nút "uploading an existing file" để kéo thả toàn bộ thư mục `hoanglong-bus` lên (trừ thư mục `node_modules`).

### Bước 3 — Chạy code trên Render (miễn phí)

1. Vào [render.com](https://render.com) → đăng nhập bằng GitHub → **New → Web Service**
2. Chọn repo bạn vừa tải lên
3. Điền cấu hình:
   - **Root Directory**: `backend`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
4. Vào tab **Environment**, thêm các biến:
   | Key | Value |
   |---|---|
   | `DATABASE_URL` | Chuỗi kết nối lấy ở Bước 1 |
   | `JWT_SECRET` | Một chuỗi ngẫu nhiên dài — tạo bằng cách chạy `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` trên máy bạn rồi dán vào |
   | `NODE_ENV` | `production` |
5. Bấm **Create Web Service**. Chờ vài phút, Render sẽ cấp cho bạn 1 địa chỉ dạng `https://hoanglong-xxxx.onrender.com`
6. Vào phần **Logs** trên Render, tìm dòng in ra **mật khẩu admin được tạo tự động** — lưu lại ngay, chỉ hiện 1 lần

Xong! Bây giờ **bất kỳ ai, ở bất kỳ mạng Wifi/4G nào**, vào đúng địa chỉ `https://hoanglong-xxxx.onrender.com` đều dùng chung một dữ liệu — khách đăng ký ở đâu, admin cũng thấy ngay lập tức, vì tất cả cùng nói chuyện với một database PostgreSQL duy nhất.

**Lưu ý gói miễn phí của Render**: server sẽ "ngủ" sau ~15 phút không có người truy cập, và mất khoảng 30–60 giây để "thức dậy" ở lượt truy cập đầu tiên sau đó. Nếu cần luôn sẵn sàng tức thì, cần nâng cấp gói trả phí (khoảng 7 USD/tháng).

(Muốn tạo dữ liệu mẫu trên server thật, vào tab **Shell** của Render và chạy `npm run seed`.)

---

## ✅ Chức năng đã triển khai

### Khách hàng
- Đăng ký / Đăng nhập / Đăng xuất, quên mật khẩu (OTP), đổi mật khẩu, cập nhật thông tin tài khoản
- Tìm chuyến theo điểm đi/đến/ngày (chỉ hiện chuyến **chưa khởi hành** của tuyến còn hoạt động; kiểm tra điểm đi ≠ điểm đến)
- **Đặt vé không cần đăng nhập** (UC10): chọn ghế → ghế được **giữ 10 phút ngay khi chọn**, bỏ chọn thì nhả → nhập thông tin + điểm đón/trả → xem lại → xác nhận
- Vé tạo ra ở trạng thái **Chưa thanh toán**, ghế vẫn **Đang giữ** (chỉ thành **Đã đặt** khi Admin xác nhận thanh toán)
- Thanh toán (UC11): chọn tiền mặt / chuyển khoản / ví điện tử, bấm "Tôi đã thanh toán" → vé **Chờ xác nhận**, **hạn giữ ghế tạm dừng** trong lúc chờ Admin
- **Quá 10 phút chưa hoàn tất thanh toán** (vé Chưa thanh toán / Thất bại, kể cả tiền mặt) → vé tự hủy với lý do "Hết hạn giữ chỗ", ghế trả về Trống, khách được thông báo
- Tra cứu vé bằng **mã vé + SĐT** (khách không đăng nhập) hoặc xem "Vé hiện tại / Lịch sử" khi đã đăng nhập; hủy vé có nhập lý do, vé đã thanh toán phát sinh yêu cầu hoàn tiền

### Quản trị viên
- Quản lý xe, tài xế, tuyến, chuyến — có kiểm tra **trùng lịch xe/tài xế**, chỉ phân công xe "Đang hoạt động" / tài xế "Đang làm việc", tự tính giờ đến dự kiến
- **Xóa mềm (BR09)**: xe/tài xế/tuyến đã phát sinh chuyến chuyển sang "Ngừng hoạt động" thay vì bị xóa; **BR10**: chuyến đã có vé đã thanh toán không được sửa; **hủy chuyến** tự hủy các vé và tạo yêu cầu hoàn tiền
- Quản lý ghế: khóa/mở khóa ghế theo từng chuyến
- Quản lý vé: tìm kiếm, lọc theo trạng thái/thanh toán/hoàn tiền/**khoảng ngày đặt**, cột **"Thời gian đặt"** và **"Hạn thanh toán"** (10 phút; vé Chờ xác nhận hiện "Tạm dừng"), tự làm mới mỗi 30 giây
- Xác nhận/từ chối thanh toán, xác nhận/từ chối hoàn tiền
- Quản lý khách hàng (tìm kiếm, lịch sử, tổng chi tiêu)
- Báo cáo doanh thu: theo tuyến/ngày/xe, top khách hàng, lọc theo khoảng thời gian

---

## 🗄️ Về database PostgreSQL

- `db.js` tự tạo đủ bảng và **tự thêm cột mới** vào database đã tồn tại mỗi khi khởi động (không mất dữ liệu cũ khi cập nhật code)
- Các cột thời điểm nghiệp vụ nội bộ (`created_at`, `hold_expires_at`, `reset_otp_expires`) dùng kiểu `TIMESTAMPTZ` (có múi giờ) để tính toán chính xác dù server đặt ở bất kỳ đâu trên thế giới
- Cột giờ khởi hành chuyến (`departure_time`) giữ nguyên dạng chuỗi text để không bị lệch giờ hiển thị
- Thao tác giữ ghế/đặt vé dùng câu lệnh `UPDATE ... WHERE status='available'` **nguyên tử**, đã kiểm thử với 30 yêu cầu đồng thời cùng giữ 1 ghế — chỉ đúng 1 yêu cầu thành công, đảm bảo không trùng ghế khi nhiều người dùng thật truy cập cùng lúc

### 💾 Sao lưu dữ liệu
```bash
npm run backup
```
Cần có `pg_dump` (đi kèm khi cài PostgreSQL). Tạo file `.sql` trong `backend/backups/`, tự xóa bản cũ hơn 30 ngày. Khôi phục bằng:
```bash
psql "$DATABASE_URL" -f backend/backups/ten-file-backup.sql
```
Nên đặt lịch `npm run backup` chạy tự động hằng ngày qua Task Scheduler (Windows) / cron (Linux/Mac), hoặc dùng tính năng backup tự động có sẵn của Supabase/Neon (cả hai đều có bản miễn phí kèm point-in-time recovery vài ngày gần nhất).

## 📧 Gửi email OTP / thông báo hủy vé thật (tùy chọn)
Mặc định, khi chưa cấu hình SMTP, các thông báo được **ghi ra console server** để kiểm thử (không hiển thị cho khách trên giao diện — đúng chuẩn bảo mật). Để gửi email thật, điền `SMTP_HOST/SMTP_USER/SMTP_PASS` trong `.env` (xem chú thích trong file).

## 🔒 Bảo mật
- Mật khẩu hash bằng bcrypt, không lưu plaintext
- JWT hết hạn sau 7 ngày; khi `NODE_ENV=production`, bắt buộc `JWT_SECRET` mạnh (≥24 ký tự, không dùng giá trị mặc định) — server sẽ từ chối khởi động nếu không đáp ứng
- Mọi API xác nhận thanh toán/hoàn tiền chỉ admin gọi được (đã kiểm thử: khách tự gọi bị từ chối 401)
- Xem / thanh toán / hủy vé (BR11): chủ tài khoản, hoặc người nhập **đúng mã vé + SĐT đặt vé**; admin thao tác được mọi vé. Mã nội bộ (id) một mình không còn đủ quyền
- Khách chỉ hủy được vé của chuyến **chưa khởi hành**
- OTP được hash trước khi lưu, tự hết hạn sau 10 phút, không hiển thị trên giao diện khách

## ⚠️ Việc nên làm thêm trước khi vận hành thật với khách hàng thật
- Tích hợp cổng thanh toán thật (VNPay/Momo/ZaloPay) thay vì luồng xác nhận thủ công hiện tại
- Thêm giới hạn tốc độ request (rate limiting) cho API đăng nhập/quên mật khẩu để chống brute-force
- Cân nhắc nâng cấp gói Render trả phí nếu không muốn server "ngủ" khi vắng khách

# Đối chiếu code ↔ tài liệu thiết kế (QLDA_CNTT.docx) và các thay đổi

## 1. Luồng đặt vé – trước và sau khi sửa

| Nội dung | Code cũ | Theo tài liệu | Đã sửa |
|---|---|---|---|
| Giữ ghế (UC09) | Chỉ giữ khi bấm "Đặt vé" | Giữ 10 phút **ngay khi chọn ghế**, bỏ chọn thì nhả | `POST /seats/trip/:id/hold` + `/release`, có token chủ ghế; giao diện giữ/nhả theo từng lần bấm, có đếm ngược |
| Tạo vé (UC10) | Ghế chuyển **Đã đặt** ngay | Ghế vẫn **Đang giữ**, vé **Chưa thanh toán**, hạn 10 phút | Ghế giữ tiếp 10 phút, lưu `payment_deadline`; kiểm tra ghế còn được giữ cho đúng khách |
| Phương thức thanh toán | Chọn trong form đặt vé | Chọn ở bước thanh toán (UC11) | Bỏ khỏi form đặt vé, chọn ở bước thanh toán / khi thanh toán lại |
| Xem lại thông tin (UC28) | Không có | Có màn hình kiểm tra trước khi xác nhận | Thêm bước "Xác nhận đặt vé" |
| Điểm đón / trả (UC27) | Có API, UI không nhập | Có | Chọn từ các điểm dừng của tuyến |
| "Tôi đã thanh toán" (UC11) | Chỉ chuyển khoản / ví; tiền mặt "Hoàn tất đặt chỗ" | Cả 3 phương thức → **Chờ xác nhận**, tạm dừng hạn giữ ghế | Áp dụng cho cả 3 phương thức; ghế giữ nguyên, `hold_expires_at = NULL` |
| Hết hạn (UC24) | 30 phút, chỉ chuyển khoản/ví | **10 phút**, mọi phương thức, vé Chờ xác nhận không bị hủy | Job + xử lý ngay khi xem sơ đồ ghế/đặt vé; lý do "Hết hạn giữ chỗ"; có thông báo |
| Admin xác nhận (UC20) | Ghế "Đã đặt" từ lúc tạo vé | Xác nhận xong ghế mới **Đã đặt** | `held → booked` khi xác nhận; chỉ vé Chờ xác nhận hoặc tiền mặt chưa thanh toán |
| Admin từ chối (UC35) | Vé Thất bại | Khách gửi lại được | Thất bại + gia hạn giữ ghế 10 phút để khách gửi lại |
| Hủy vé (UC13/21) | Không nhập lý do, hủy được cả vé của chuyến đã chạy | Có lý do, chỉ hủy chuyến chưa khởi hành | Thêm lý do, chặn hủy sau giờ khởi hành (admin không bị chặn) |
| Tra cứu / quyền (UC12, BR11) | Chỉ cần mã nội bộ, `GET /tickets/:id` lộ vé cho bất kỳ ai | Mã vé **+ SĐT** | `POST /tickets/lookup`; xem/thanh toán/hủy yêu cầu chủ vé hoặc đúng SĐT; trang "Vé của tôi" cho khách vãng lai |
| Lịch sử vé (UC32) | 1 danh sách | Vé hiện tại / lịch sử | 2 tab |
| Tìm chuyến (UC07) | Không kiểm tra | Kiểm tra điểm đi ≠ đến, ngày hợp lệ | Kiểm tra ở cả giao diện và API; ẩn chuyến của tuyến ngừng hoạt động |

## 2. Quản lý chuyến / tài nguyên

- **Tạo chuyến (UC18/38):** chỉ xe "Đang hoạt động", tài xế "Đang làm việc", tuyến đang hoạt động; tự tính **giờ đến dự kiến**.
- **BR10:** chuyến đã có vé *đã thanh toán* không được sửa tuyến/xe/tài xế/giờ/giá (vẫn đổi được trạng thái).
- **Hủy chuyến:** tự hủy các vé còn hiệu lực, vé đã thanh toán phát sinh hoàn tiền "Chờ xác nhận", thông báo khách; không mở lại được.
- **Đổi xe** của chuyến chưa có vé: sinh lại sơ đồ ghế (trước đây sơ đồ không đổi theo xe).
- **BR09 – xóa mềm:** xe/tài xế/tuyến đã có chuyến → "Ngừng hoạt động" thay vì xóa; thêm cột `routes.status`. Kiểm tra trùng biển số / GPLX / tuyến khi sửa.
- Trạng thái chuyến hiển thị đúng tên trong tài liệu: Đã khởi hành, Đã hoàn thành.

## 2b. Báo cáo – thống kê (UC23, BR12)

- Doanh thu tính trên vé "Đã thanh toán"; vé đã hoàn tiền (`refunded`) tự bị trừ. Trước đây mọi vé đã hủy đều bị loại, kể cả vé hủy mà hoàn tiền còn chờ/bị từ chối (nhà xe vẫn đang giữ tiền).
- Thêm lọc theo **tuyến** (và theo chuyến qua API `?trip_id=`), thêm "ghế đã sử dụng" và "số chuyến" theo khoảng thời gian.

## 3. Dữ liệu chuyến (seed)

`npm run seed` giờ **bổ sung** thay vì chỉ chạy khi DB trống, và chạy lại nhiều lần an toàn:
- 16 xe, 18 tài xế, 26 tuyến (đủ chiều đi/về), nhiều khung giờ theo độ dài tuyến, loại xe và giá vé theo loại xe.
- Chuyến 3 ngày qua (Đã hoàn thành) + 14 ngày tới; xếp xe/tài xế **không trùng lịch** (60 phút quay vòng như UC38); đều có giờ đến dự kiến.
- Bổ sung giờ đến cho các chuyến cũ chưa có. Tùy chọn: `--days`, `--past`, `--trips-only`, `--demo-tickets`.

## 4. Thay đổi cấu trúc dữ liệu (tự migrate khi khởi động, không mất dữ liệu cũ)

`tickets.payment_deadline`, `seats.hold_token`, `routes.status` và một số chỉ mục theo mục 2.7.3.
Hai cột đầu là chi tiết cài đặt (tài liệu chỉ nêu "hạn thanh toán" và "ghế vẫn được giữ cho khách").

## 5. Giả định / điểm cần bạn xác nhận

1. Tài liệu không nói rõ khi Admin **từ chối** thanh toán: mình gia hạn giữ ghế thêm 10 phút để khách gửi lại, quá hạn thì tự hủy.
2. Vé **tiền mặt** cũng tự hủy sau 10 phút nếu khách chưa bấm "Tôi đã thanh toán" (đúng UC24, nhưng khác hành vi cũ). Admin vẫn xác nhận trực tiếp được trong 10 phút đó.
3. Vé tạo từ bản cũ không có `payment_deadline` nên **không bị tự hủy** (tránh hủy nhầm vé thật); ghế của các vé cũ vẫn là "Đã đặt".
4. Chưa đụng tới: đăng ký/đăng nhập/OTP và mức phí hủy vé (tài liệu không nêu con số).
5. Dữ liệu seed không xét vị trí địa lý của xe (xe có thể "nhảy" giữa 2 đầu tuyến) – chỉ để demo.

## 6. Đợt sửa theo kết quả đối chiếu PTTKHT (bảo mật, nghiệp vụ, báo cáo, CSDL)

**Bảo mật (NFR05, NFR06)**
- `admin.js`: thoát ký tự HTML (`esc`) cho mọi dữ liệu người dùng nhập khi hiển thị; giá trị trong ô nhập/dropdown cũng được thoát; các nút "Sửa" không còn nhúng JSON vào thuộc tính `onclick` (dùng mã chuyến/xe/tài xế/tuyến rồi tra trong bộ nhớ đệm) — chặn stored XSS qua tên hành khách, tên khách hàng, biển số...
- `GET /api/drivers`, `/api/vehicles` (và `/:id`) nay yêu cầu quyền Admin; API chuyến không còn trả `driver_phone` công khai.
- Đăng ký / cập nhật tài khoản: kiểm tra họ tên, số điện thoại, email; chuẩn hóa số điện thoại khi đăng ký/đăng nhập.
- Quên mật khẩu: không còn tiết lộ số điện thoại nào đã đăng ký; OTP sinh bằng `crypto.randomInt`; nhập sai quá 5 lần thì OTP bị hủy (cột mới `users.reset_otp_attempts`).
- Giới hạn tốc độ (`middleware/rateLimit.js`) cho đăng nhập, đăng ký, quên/đặt lại mật khẩu, tra cứu vé; thêm tiêu đề bảo mật cơ bản; CORS mặc định đóng (mở bằng `CORS_ORIGIN`); `TRUST_PROXY` khi chạy sau proxy.

**Nghiệp vụ**
- Hủy vé đang "Chờ xác nhận" (khách đã báo chuyển tiền) nay tạo yêu cầu hoàn tiền "Chờ xác nhận" để Admin đối chiếu, thay vì bỏ qua hoàn tiền; giao diện khách giải thích rõ.
- NFR12: thêm cột `payment_submitted_at`, `payment_confirmed_at`, `payment_confirmed_by`, `payment_rejected_at`, `cancelled_at`, `refund_requested_at`, `refund_processed_at`, `refund_processed_by`.
- Trạng thái chuyến chỉ đi tiến (đã lên lịch → đã khởi hành → đã hoàn thành; hủy được trước khi hoàn thành); đổi trạng thái đơn thuần không còn bị chặn bởi lịch của chuyến khác.
- BR03: kiểm tra trùng lịch xe/tài xế nằm trong transaction có khóa (`pg_advisory_xact_lock`), nên hai Admin tạo/sửa chuyến cùng lúc không thể cùng xếp một xe.

**Báo cáo / quản trị (R21, R25, R29–R34, NFR10)**
- Báo cáo: thêm doanh thu theo chuyến, tỷ lệ lấp đầy (tổng, theo chuyến, theo xe), số chuyến và vé hủy theo tuyến, số khách thường xuyên (≥ 2 vé), lọc theo từng đầu ngày, theo tuyến và theo chuyến. "Ghế đã sử dụng" chỉ tính vé còn hiệu lực.
- "Tổng chi tiêu" của khách chỉ tính vé đã thanh toán (BR12); thêm nút xem lịch sử đặt vé của từng khách (R29).
- Quản lý vé: lọc theo chuyến (nút "Vé" ở danh sách chuyến); danh sách chuyến hiển thị ghế trống / đã đặt / tổng.
- Trang quản trị mặc định vào "Tổng quan & báo cáo"; có thanh tab điều hướng cho màn hình nhỏ.

**CSDL (`db.js`)**: thêm CHECK theo từ điển dữ liệu (tạo kiểu `NOT VALID` để không hỏng dữ liệu cũ), `payment_method` NOT NULL, UNIQUE số GPLX, chỉ mục `trips(route/vehicle/driver)`, `tickets(trip/user)`, chỉ mục một phần cho ghế đang giữ — tất cả chạy lặp lại an toàn khi khởi động.

**Còn lại, cần Nhà tài trợ / nhóm quyết định**: thời hạn hủy và mức hoàn tiền (BR07) vẫn chưa có con số nên chưa thể chặn hủy muộn; buffer quay vòng 60 phút của BR03 và việc cho phép chuyến chưa có tài xế (BR05) nên ghi rõ trong tài liệu.

## 7. Làm mới chuyến xe
- `seed.js`: thêm `--reset` (xóa chuyến chưa có vé, giữ chuyến đã có vé), `--until=YYYY-MM-DD`, bảng giá thị trường `MARKET_PRICES` theo tuyến × loại xe, tăng ~15% các ngày 23–25/12 và 30–31/12.
- `npm run reseed` = `node seed.js --trips-only --reset --past=0 --until=2026-12-31`.

## 8. Mã QR thanh toán và tài khoản hoàn tiền
- `backend/utils/vietqr.js`, `routes/payment.js`: tạo mã VietQR thật (số tiền + mã vé), cấu hình bằng `BANK_*` trong `.env`.
- Đặt vé: thêm 3 ô tùy chọn ngân hàng / số tài khoản / tên chủ tài khoản; khi hủy vé đã thanh toán thì bắt buộc nhập nếu chưa có. Admin thấy thông tin này ở cột "Hoàn tiền".

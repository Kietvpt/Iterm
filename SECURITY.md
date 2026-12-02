# Chính sách Bảo mật — Iterm (Security Policy)

**Iterm** là ứng dụng điều khiển máy chủ Linux chạy hoàn toàn cục bộ (**Local-First**) có hỗ trợ AI Agent tương tác trực tiếp. Vì công cụ liên quan trực tiếp đến hạ tầng máy chủ, bảo mật là ưu tiên số 1 trong mọi quyết định thiết kế.

## 1. Mô hình Bảo vệ Nhiều lớp (Defense-in-Depth)

1. **Chỉ lắng nghe cục bộ (`127.0.0.1`):**
   - Toàn bộ HTTP API, WebSocket và MCP Bridge chỉ bind vào `127.0.0.1`, tuyệt đối không mở ra mạng LAN hay Internet (`0.0.0.0`).
   - Mọi yêu cầu API/WebSocket đều yêu cầu **Session Token** (`X-Iterm-Token`) sinh ngẫu nhiên mỗi phiên và kiểm tra header `Origin` / `Host` để chống tấn công DNS Rebinding từ trình duyệt.
2. **Chính sách Default-Deny cho AI Agent:**
   - **Hard-Block tuyệt đối:** Các lệnh phá hủy cực đoan (`rm -rf /`, `mkfs`, `dd of=/dev/...`, fork bomb, `curl | bash`, `base64 -d | sh`, v.v.) bị chặn cứng ngay tại engine.
   - **Strict Read-Only Allowlist:** Chỉ các lệnh đọc thuần túy nằm trong danh sách trắng (sau khi phân tích cú pháp, đảm bảo không có toán tử ghép lệnh `;`, `&&`, `||`, `|`, `$()`, redirect `>`) mới có thể chạy tự động — và có thể tắt hoàn toàn trên máy chủ gắn nhãn `prod` (chế độ `PARANOID`).
   - **Human-in-the-Loop Approval Gate:** Mọi lệnh còn lại bắt buộc tạm dừng chờ người vận hành xem lý do, kiểm tra phân tích rủi ro và bấm **Duyệt / Sửa lệnh / Từ chối**.
3. **Phòng chống Agent Chạy Mất Kiểm Soát:**
   - **Rate Limiter:** Giới hạn số lệnh mỗi phút của từng Agent.
   - **Circuit Breaker:** Tự động đóng băng Agent nếu liên tục gọi lệnh bị chặn hoặc vượt ngưỡng bất thường.
   - **Emergency Kill Switch:** Một nút bấm duy nhất để đóng băng toàn bộ Agent và gửi tín hiệu hủy tiến trình đang chạy trên server.
4. **Bảo vệ Bí mật & Chống Prompt Injection:**
   - Khóa SSH / mật khẩu lưu trong Vault mã hóa `AES-256-GCM`, không bao giờ trả về cho UI hay AI Agent.
   - Hỗ trợ xác thực SSH Host Key (`known_hosts` TOFU) chống giả mạo máy chủ (MITM).
   - **Secret Redaction:** Tự động che mật khẩu, Private Key, Bearer Token, AWS Key trong stdout/stderr trước khi gửi lại cho AI Agent hoặc lưu Audit Log.
   - Output từ máy chủ gửi về MCP luôn được đóng gói trong thẻ `<untrusted_server_output>` để giảm thiểu rủi ro Indirect Prompt Injection.

## 2. Khuyến nghị khi Triển khai Thực tế

- Tạo một tài khoản Linux riêng với quyền tối thiểu (**Least Privilege**) trên máy chủ cho các tác vụ của AI Agent thay vì đăng nhập trực tiếp bằng `root`.
- Gắn nhãn môi trường `prod` và đặt chế độ `PARANOID` (duyệt 100% lệnh) cho mọi máy chủ vận hành thực tế.
- Không bao giờ commit thư mục `data/`, tệp `.env`, hay khóa SSH vào kho mã nguồn.

## 3. Báo cáo Lỗ hổng Bảo mật

Nếu bạn phát hiện lỗi có thể lách qua `CommandPolicyEvaluator`, làm lộ bí mật hoặc vượt qua `ApprovalGate`, vui lòng báo cáo trực tiếp cho người duy trì dự án qua kênh bảo mật riêng trước khi công khai.

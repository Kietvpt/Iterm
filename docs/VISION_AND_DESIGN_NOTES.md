# Iterm — Ghi chú Tầm nhìn, Triết lý Thiết kế & Định hướng Cộng đồng

> Tài liệu này lưu giữ những ý tưởng cốt lõi, quyết định kiến trúc và nguyên tắc bảo mật quan trọng của **Iterm** trong suốt quá trình phát triển, nhằm làm nền tảng để biên soạn bộ tài liệu chính thức cho cộng đồng mã nguồn mở (`README.md`, `ARCHITECTURE.md`, `CONTRIBUTING.md`, `SECURITY.md`).

---

## 1. Bài toán Gốc (Why Iterm Exists)

Khi làm việc với AI Agent để quản trị hoặc gỡ lỗi máy chủ Linux, quy trình hiện tại rất rời rạc và rủi ro:
- Người dùng phải chat với Agent -> copy lệnh -> dán thủ công vào terminal SSH -> copy output -> dán ngược lại cho Agent.
- Nếu cho AI Agent toàn quyền chạy lệnh tự do trên server thì lại quá nguy hiểm (lỗi thao tác, lệnh phá hủy, chạy vòng lặp mất kiểm soát, lộ khóa bí mật hoặc dính Prompt Injection từ log máy chủ).

**Iterm** giải quyết bài toán này bằng cách trở thành **Lớp Kiểm soát An toàn (Local-First Secure Control Plane)** nằm giữa **Người vận hành**, **AI Agent** và **Máy chủ Linux**:
- **Không còn copy-paste thủ công:** AI Agent tương tác trực tiếp qua giao thức chuẩn **MCP (Model Context Protocol)**.
- **Minh bạch tuyệt đối:** Bảng theo dõi thời gian thực ghi lại mọi lệnh Agent gửi, lý do, kết quả và trạng thái.
- **Con người giữ quyền tối thượng (Human-in-the-Loop):** Mọi lệnh quan trọng/nguy hiểm đều bị chặn lại chờ duyệt, chỉnh sửa hoặc từ chối trước khi chạm tới máy chủ.

---

## 2. Các Nguyên tắc Bất biến (Core Principles)

1. **100% Local-First & Zero-Telemetry:**
   - Ứng dụng chạy hoàn toàn trên máy người dùng (`127.0.0.1`), không có máy chủ cloud trung gian, không thu thập dữ liệu hay khóa SSH.
2. **Secure by Default (An toàn ngay từ cấu hình mặc định):**
   - Áp dụng **Default-Deny**: chỉ tự động cho phép các lệnh đọc thuần túy nằm trong Strict Allowlist (sau khi tách toán tử shell). Mọi lệnh khác mặc định yêu cầu người dùng duyệt.
   - **Hard-Block tuyệt đối** với các lệnh phá hủy cực đoan (`rm -rf /`, `mkfs`, `dd of=/dev/...`, fork bomb, `curl | bash`, `base64 -d | sh`).
   - **Chống Agent mất kiểm soát:** Rate Limiter, Circuit Breaker tự đóng băng Agent khi bất thường, Command Timeout và nút **Emergency Kill Switch** dừng khẩn cấp toàn bộ tiến trình.
   - **Bảo vệ dữ liệu nhạy cảm:** Secret Redaction tự động che mật khẩu/token/private key trước khi trả output về cho LLM hoặc ghi Audit Log; bọc `<untrusted_server_output>` chống Prompt Injection gián tiếp.
   - **Bảo vệ giao tiếp cục bộ:** Chỉ bind `127.0.0.1`, bắt buộc Session Token + Origin Check chống DNS Rebinding; xác thực SSH Host Key (`known_hosts` TOFU).
3. **Open-Source & Extensible by Design:**
   - Không hardcode bất kỳ thông tin cá nhân, IP hay khóa thật nào trong mã nguồn.
   - Thiết kế tách biệt rõ 4 miền nghiệp vụ (O-DDD) để cộng đồng dễ đọc, dễ kiểm toán bảo mật và dễ đóng góp tính năng mới.

---

## 3. Các Điểm Mở rộng cho Cộng đồng (Extensibility Roadmap)

Để người dùng và các lập trình viên cộng đồng có thể dễ dàng bổ sung ý tưởng, kiến trúc Iterm được thiết kế sẵn các điểm cắm (extension points):

| Điểm mở rộng | Mặc định trong MVP | Ý tưởng cộng đồng có thể mở rộng |
| :--- | :--- | :--- |
| **Policy & Risk Rules** (`security_gate`) | Bộ quy tắc Default-Deny + Hard-Block + Read-Only Allowlist | Bộ quy tắc theo chuyên ngành (Kubernetes, Docker, PostgreSQL, Nginx), quy tắc dùng LLM cục bộ để giải thích lệnh |
| **Server Transports** (`server_core`) | `SSH2` + `PTY` cho máy chủ Linux | Kết nối `Docker Exec`, `Kubernetes Pod Exec`, `SSM (AWS)`, `Tailscale SSH`, `Jump Host / Bastion` |
| **Approval Channels** (`agent_bridge` / `control_studio_ui`) | Hộp thoại duyệt trực tiếp trên Web Studio | Duyệt lệnh từ xa qua Telegram Bot, Discord, Slack hoặc thông báo Native Desktop |
| **Audit & Observability** (`security_gate`) | Sổ cái SQLite cục bộ + Live Monitor UI | Xuất log sang JSON/CSV, tích hợp Webhook, SIEM hoặc phát lại phiên terminal (Session Replay) |
| **Agent Protocols** (`agent_bridge`) | MCP Server chuẩn (`stdio` / `127.0.0.1`) | Plugin SDK cho các framework Agent khác (LangGraph, CrewAI, AutoGen, CLI Agents) |

---

## 4. Danh mục Tài liệu Cộng đồng Dự kiến

Khi hoàn thiện các giai đoạn cốt lõi, các ghi chú tại đây sẽ được phát triển thành bộ tài liệu chuẩn:
- `README.md` — Giới thiệu dự án, kiến trúc trực quan, hướng dẫn cài đặt nhanh trong 2 phút và kết nối MCP.
- `SECURITY.md` — Mô hình đe dọa (Threat Model), cơ chế bảo vệ máy chủ, quy trình báo cáo lỗ hổng bảo mật.
- `ARCHITECTURE.md` — Giải thích 4 miền nghiệp vụ (`server_core`, `security_gate`, `agent_bridge`, `control_studio_ui`) và luồng dữ liệu.
- `CONTRIBUTING.md` — Hướng dẫn đóng góp, cách viết thêm Policy Rule, Transport hoặc UI widget mới.

---

## 5. Nhật ký Ý tưởng & Quyết định (Decision Log)

- **2026-12-02:** Chốt định hướng **Local-First + Open-Source Ready**, ưu tiên kiến trúc **Local Daemon + Local Web UI** (`127.0.0.1`) để nhẹ, dễ cài đặt và dễ mở rộng cho cộng đồng (có thể đóng gói Desktop App sau).
- **2026-12-02:** Chốt cơ chế phòng vệ nhiều lớp chống AI Agent chạy ngoài tầm kiểm soát (Default-Deny Allowlist, Hard-Block, Circuit Breaker, Emergency Kill Switch, Secret Redaction, Prompt Injection Wrapper).

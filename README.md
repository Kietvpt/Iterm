# Iterm

**Iterm** là ứng dụng Desktop mã nguồn mở chạy hoàn toàn cục bộ (**Local-First**) giúp bạn điều khiển các máy chủ Linux qua SSH và cho phép **AI Agent** tương tác, chạy lệnh trực tiếp thông qua **MCP (Model Context Protocol)** một cách an toàn — không cần copy-paste thủ công.

## Tính năng chính

- **Quản lý Session linh hoạt:** Tổ chức máy chủ theo thư mục, kéo thả session, chia khung nhiều ô (Split Panes) và giữ sống phiên Terminal `xterm.js`.
- **AI Agent tương tác trực tiếp (MCP):** Kết nối thẳng AI Agent (Antigravity, Claude Desktop, Cursor...) vào máy chủ Linux.
- **Giám sát & Duyệt lệnh (Human-in-the-Loop):** Theo dõi toàn bộ lệnh Agent chạy theo thời gian thực; tự động chặn lệnh nguy hiểm, yêu cầu duyệt trước các lệnh quan trọng và có nút dừng khẩn cấp (**Emergency Kill**).
- **Bảo mật cục bộ:** Chỉ chạy trên `127.0.0.1`, mã hóa khóa/mật khẩu AES-256-GCM, hỗ trợ nhập mật khẩu trực tiếp không lưu lên đĩa và tự động che dữ liệu nhạy cảm khỏi log.
- **Giao diện thân thiện:** Hỗ trợ Light / Dark Mode và song ngữ Việt / Anh (`VI / EN`).

## Yêu cầu

- **Node.js >= 22.14**

## Cài đặt & Khởi chạy

```bash
# 1. Tải mã nguồn
git clone https://github.com/Kietvpt/Iterm.git
cd Iterm

# 2. Cài đặt thư viện
npm install
npm --prefix ui install

# 3. Biên dịch giao diện
npm run build:ui

# 4. Chạy ứng dụng Desktop
npm run app
```

*(Trên Windows PowerShell, nếu gặp lỗi ExecutionPolicy khi gọi `npm`, hãy dùng `npm.cmd` thay cho `npm`.)*

### Đóng gói file cài đặt Windows (`.exe`)

```bash
npm run package:win
```

### Chạy kiểm thử bảo mật

```bash
npm test
```

## Tài liệu thêm

- [SECURITY.md](./SECURITY.md) — Kiến trúc bảo mật & khuyến nghị vận hành.
- [docs/VISION_AND_DESIGN_NOTES.md](./docs/VISION_AND_DESIGN_NOTES.md) — Tầm nhìn dự án & định hướng mở rộng cho cộng đồng.

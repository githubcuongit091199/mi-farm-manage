# Kho Tệp

Kho tài liệu dùng chung cho danh sách tài khoản Google được cấp quyền. Bạn có thể tạo thư mục lồng nhau, tải nhiều tệp lên, xem trước ảnh phổ biến và tải hoặc xóa tệp. Tìm kiếm theo tên trên toàn bộ kho hỗ trợ tiếng Việt có dấu và không dấu.

Địa chỉ hiện tại là [manage.mi-farm-manage.workers.dev](https://manage.mi-farm-manage.workers.dev/).

Cloudflare Workers phục vụ website và API. D1 lưu cây thư mục, thông tin tệp và phiên đăng nhập. R2 Standard lưu nội dung tệp trong bucket riêng tư. Email mặc định là `ng.qcuong091199@gmail.com`. API kiểm tra danh sách email ở mỗi lần truy cập và tự từ chối phiên của email đã bị xóa khỏi danh sách sau khi triển khai cấu hình mới.

## Chạy cục bộ

Cài Node.js 22 trở lên, rồi chạy:

```powershell
npm ci
npm run db:local
npm run dev
```

Mở [http://localhost:8787](http://localhost:8787). Để đăng nhập thật ở môi trường cục bộ, sao chép `.dev.vars.example` thành `.dev.vars`, điền Google Client ID và Client Secret rồi khởi động lại Wrangler. Thêm `http://localhost:8787/auth/callback` vào **Authorized redirect URIs** trong Google Cloud. Wrangler dùng D1 và R2 mô phỏng tại máy cho các lệnh cục bộ.

```powershell
npm run check
npm test
npm run deploy -- --dry-run
```

## Triển khai công khai

1. Đăng nhập Cloudflare bằng `npx wrangler login` và thiết lập subdomain `workers.dev` trong mục **Workers & Pages**. Bật R2 trong Cloudflare Dashboard. Cloudflare yêu cầu kích hoạt đăng ký R2 qua bước checkout.
2. Nếu triển khai vào tài khoản Cloudflare khác, tạo D1 và thay `database_id` trong `wrangler.jsonc` bằng ID D1 mới. Tạo bucket R2 Standard nếu tài khoản chưa có bucket cho ứng dụng. Điều chỉnh `bucket_name` cho khớp nếu dùng tên khác. Giữ bucket ở chế độ riêng tư và tắt đường dẫn công khai R2.

   ```powershell
   npx wrangler d1 create kho-tep
   npx wrangler r2 bucket create kho-tep-private
   npm run db:remote
   npm run deploy
   ```

3. Sao chép URL `https://manage.<subdomain>.workers.dev` mà Wrangler trả về. Trong [Google Auth Platform](https://console.cloud.google.com/auth/overview), thiết lập branding, audience và tạo OAuth client loại **Web application**. Thêm URL vừa nhận với đuôi `/auth/callback` vào **Authorized redirect URIs**. Nếu OAuth app ở chế độ **Testing**, thêm các tài khoản được cấp quyền vào **Test users** khi Google yêu cầu.
4. Lưu thông tin Google vào Workers Secrets. Wrangler sẽ yêu cầu nhập giá trị tương ứng cho từng lệnh.

   ```powershell
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```

5. Mở URL production, đăng nhập bằng email mặc định, tạo thư mục con và tải thử một tệp. Dùng cửa sổ riêng tư để kiểm tra một tài khoản ngoài danh sách bị từ chối.

## Triển khai tự động từ GitHub

Cloudflare Workers Builds kết nối repo `githubcuongit091199/mi-farm-manage` với Worker production `manage`. Mỗi lần push lên `master`, Cloudflare chạy `npm run check && npm test`, rồi chạy `npm run deploy` nếu kiểm tra thành công. Xem lịch sử tại **Workers & Pages → manage → Deployments**. Các nhánh khác không có bản preview.

Để cấp quyền cho nhiều người, sửa `ALLOWED_EMAILS` trong `wrangler.jsonc` thành danh sách email cách nhau bằng dấu phẩy, rồi push lên `master`. Khi Google OAuth đang dùng danh sách Test users, cập nhật danh sách đó cùng lúc.

## Dung lượng và lưu dữ liệu

- D1 Free có tối đa **500 MB cho mỗi cơ sở dữ liệu**. Mỗi tệp tải lên được giới hạn **95 MB**. [Giới hạn D1](https://developers.cloudflare.com/d1/platform/limits/)
- R2 Standard có **10 GB-tháng** dung lượng miễn phí cùng hạn mức thao tác. Kho giới hạn tổng tệp và tải lên đang xử lý ở **9 GB**. Cloudflare tính phí R2 nếu tổng mức dùng của tài khoản vượt hạn mức miễn phí. [Bảng giá R2](https://developers.cloudflare.com/r2/pricing/) · [Kích hoạt R2](https://developers.cloudflare.com/r2/get-started/)
- Dữ liệu D1 và tệp R2 được lưu liên tục. Hạn mức dịch vụ có thể làm gián đoạn thao tác mới. Ứng dụng chỉ dọn phiên hết hạn, tải lên chưa hoàn tất đã quá một ngày và tệp đã được yêu cầu xóa.

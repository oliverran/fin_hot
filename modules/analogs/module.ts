// 以史为鉴模块的地址：一个公开页（/analogs）与一张后台页（/admin/analogs）。
// 数据由 server.ts 从 /api/analogs 与 /api/admin/analogs 发出（引擎已认领 /api/ 前缀，这里不必声明 apiPaths）。
import { defineModule } from "@aihot/contracts/modules";

export default defineModule({
  name: "analogs",
  pages: [{ path: "analogs", file: "web/pages/home.tsx" }],
  adminPages: [{ path: "admin/analogs", file: "web/admin-analogs.tsx" }],
});

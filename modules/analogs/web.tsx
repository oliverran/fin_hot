// 以史为鉴模块在网页上的插口：电脑侧栏「知识」里加一条，手机「我的」的工具里加一条，后台「系统」里加一条。
// 手机底栏不再加新 tab（编年史已经占了，入口改从「我的」进）；页面自身在 module.ts 里（web/pages/）。
import { IconHistory } from "@aihot/web/components/icons";
import { defineWebModule } from "@aihot/web/modules";

export default defineWebModule({
  name: "analogs",
  sidebar: { section: "知识", items: [{ to: "/analogs", label: "以史为鉴", icon: IconHistory }] },
  tools: [{ to: "/analogs", label: "以史为鉴", icon: <IconHistory size={20} /> }],
  admin: { system: [{ to: "/admin/analogs", label: "以史为鉴" }] },
});

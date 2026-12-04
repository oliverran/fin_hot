// 后台「以史为鉴」页：看本模块自抓的日线（美股个股、部分 A 股宽基）覆盖到哪里，并可手动刷新。
// 数据来自 /api/admin/analogs 与 /api/admin/analogs/refresh（server.ts 的 adminHandler 守卫），页面自身不落数据。
// 其余的 A 股与美股宽基指数、A 股个股走站内已有的行情库（编年史与 historyofmarket 数据集），这里不看。
import type { AdminAnalogStock, AdminAnalogs } from "@aihot/contracts/admin";
import { adminGet } from "@aihot/web/lib/admin.server";
import { useAdminAction } from "@aihot/web/features/admin/action";
import { num } from "@aihot/web/features/admin/format";
import { AdminPage, Button, Card, DataTable, Stat, Time, type Column } from "@aihot/web/features/admin/ui";

export async function loader({ request }: { request: Request }): Promise<AdminAnalogs> {
  return adminGet<AdminAnalogs>(request, "/api/admin/analogs");
}

export const meta = () => [{ title: "以史为鉴 · 后台" }];

const columns: Column<AdminAnalogStock>[] = [
  { key: "name", label: "标的", render: (r) => <span className="font-medium text-ink">{r.name}</span> },
  { key: "code", label: "代码", render: (r) => <span className="font-mono text-[12px] text-ink-3">{r.code}</span> },
  { key: "tencent", label: "行情代码", render: (r) => <span className="font-mono text-[12px] text-ink-4">{r.tencent}</span> },
  { key: "days", label: "交易日", align: "right", render: (r) => num(r.days) },
  { key: "first", label: "最早", render: (r) => <span className="num text-ink-3">{r.first ?? "—"}</span> },
  { key: "last", label: "最新", render: (r) => <span className="num text-ink-3">{r.last ?? "—"}</span> },
];

export default function AdminAnalogs({ loaderData }: { loaderData: AdminAnalogs }) {
  const { run, pending } = useAdminAction();
  const covered = loaderData.stocks.filter((stock) => stock.days > 0).length;

  return (
    <AdminPage
      title="以史为鉴"
      subtitle="A 股与美股宽基指数、A 股个股走站内已有的行情库；美股个股与部分 A 股宽基（上证 50、中证 1000、国证 2000）的历史日线由本模块用腾讯接口单独抓取，带开高低收供页面画 K 线。美股收盘后自动刷新一次，这里可以看覆盖情况并手动刷新。"
      actions={
        <Button
          tone="primary"
          busy={pending === "refresh"}
          onClick={() => run("POST", "/api/admin/analogs/refresh", undefined, { label: "refresh", success: "已刷新自抓日线" })}
        >
          手动刷新
        </Button>
      }
    >
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Stat label="自抓标的" value={num(loaderData.stocks.length)} hint="清单里的只数" />
        <Stat
          label="已有日线"
          value={`${covered} / ${loaderData.stocks.length}`}
          tone={covered === loaderData.stocks.length ? "ok" : "warn"}
        />
        <Stat label="最近落库" value={<Time at={loaderData.updatedAt} />} />
      </div>

      <Card title="自抓日线覆盖" right={<span>共 {loaderData.stocks.length} 只</span>}>
        <DataTable rows={loaderData.stocks} columns={columns} rowKey={(stock) => stock.code} empty="清单还是空的。" />
      </Card>
    </AdminPage>
  );
}

// 机会模块可选的美股标的清单：模型给美股标的时只能从这里选，落库前也按这份名单核对（见 opportunities.ts 的 resolveSymbol）。
// 以大盘科技为主，同时覆盖金融、医药、消费、能源等板块，避免落点集中在英伟达一带的半导体/AI 名字。
// 名单属于本站题材，增减直接改这里；代码与名称要与行情站的写法一致。
export const US_UNIVERSE: ReadonlyArray<{ code: string; name: string }> = [
  // 科技与半导体
  { code: "AAPL", name: "苹果" }, { code: "MSFT", name: "微软" }, { code: "GOOGL", name: "谷歌" },
  { code: "AMZN", name: "亚马逊" }, { code: "META", name: "Meta" }, { code: "NVDA", name: "英伟达" },
  { code: "AVGO", name: "博通" }, { code: "TSM", name: "台积电" }, { code: "AMD", name: "超威半导体" },
  { code: "QCOM", name: "高通" }, { code: "MU", name: "美光" }, { code: "INTC", name: "英特尔" },
  { code: "ORCL", name: "甲骨文" }, { code: "CRM", name: "赛富时" }, { code: "ADBE", name: "Adobe" },
  { code: "NFLX", name: "奈飞" }, { code: "SMCI", name: "超微电脑" }, { code: "TSLA", name: "特斯拉" },
  // 金融
  { code: "JPM", name: "摩根大通" }, { code: "BAC", name: "美国银行" }, { code: "GS", name: "高盛" },
  { code: "MS", name: "摩根士丹利" }, { code: "V", name: "维萨" }, { code: "MA", name: "万事达" },
  // 医药
  { code: "LLY", name: "礼来" }, { code: "UNH", name: "联合健康" }, { code: "JNJ", name: "强生" },
  { code: "PFE", name: "辉瑞" },
  // 消费
  { code: "WMT", name: "沃尔玛" }, { code: "COST", name: "好市多" }, { code: "KO", name: "可口可乐" },
  { code: "PG", name: "宝洁" }, { code: "MCD", name: "麦当劳" },
  // 能源、工业与其他
  { code: "XOM", name: "埃克森美孚" }, { code: "CVX", name: "雪佛龙" }, { code: "CAT", name: "卡特彼勒" },
  { code: "BA", name: "波音" }, { code: "DIS", name: "迪士尼" },
];

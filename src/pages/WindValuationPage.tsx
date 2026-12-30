import { useMemo } from "react";
import WindToolPage from "../components/WindToolPage";
import WindValuationView from "../components/WindValuationView";
import type { WindToolPageConfig } from "../components/WindToolPage";

/** Wind 估值：万得 MCP stock_get_company_valuation（当前估值/估值趋势/可比公司/可比公司相对估值分析）。
 * 展现交给 WindValuationView（排版仿公司画像：顶部「当前估值」概览卡片 + 估值趋势 / 可比公司 / 可比公司相对估值分析三类页签，
 * 页签内一律为表格）。非股票持仓（ETF/LOF 等）只提示「Wind估值仅支持股票」 */
export default function WindValuationPage() {
  // config 必须 memo：页面常驻仅 display 切换，App 任意菜单切换都会重渲染本页，
  // 未 memo 会导致 refresh 重建 → useEffect 重跑 → 每次切菜单重复请求
  const config = useMemo<WindToolPageConfig>(
    () => ({
      title: "Wind 估值",
      apiUrl: "/api/wind-valuation",
      refreshLabel: "刷新估值",
      emptyHint: "暂无估值数据（该标的可能无机构覆盖，或该次抓取失败，请刷新重试）",
      unsupportedHint: "Wind估值仅支持股票",
      renderData: (data) => <WindValuationView data={data} />,
    }),
    []
  );
  return <WindToolPage config={config} />;
}

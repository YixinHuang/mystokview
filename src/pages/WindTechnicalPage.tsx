import { useMemo } from "react";
import WindToolPage from "../components/WindToolPage";
import WindTechnicalView from "../components/WindTechnicalView";
import type { WindToolPageConfig } from "../components/WindToolPage";

/** Wind 技术分析：万得 MCP stock_get_technical_analysis（趋势 / 动能 / 波动与通道 / 关键价位）
 * + get_stock_technicals 补充的乖离率与心理线。展现交给 WindTechnicalView（排版仿公司画像：顶部「区间涨跌幅」「关键价位」概览卡片
 * + 趋势分析 / 动能指标 / 波动与通道 / 乖离率与心理线四类页签，各指标块为「行 = 指标、列 = 最近 5 日」的表格） */
export default function WindTechnicalPage() {
  // config 必须 memo：页面常驻仅 display 切换，未 memo 会导致 refresh 重建 → 每次切菜单重复请求
  const config = useMemo<WindToolPageConfig>(
    () => ({
      title: "Wind 技术分析",
      apiUrl: "/api/wind-technical",
      refreshLabel: "刷新技术面",
      emptyHint: "暂无技术面数据（该标的可能无数据，或该次抓取失败，请刷新重试）",
      renderData: (data) => <WindTechnicalView data={data} />,
    }),
    []
  );
  return <WindToolPage config={config} />;
}

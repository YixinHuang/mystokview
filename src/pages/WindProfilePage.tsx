import { useMemo } from "react";
import WindToolPage from "../components/WindToolPage";
import WindProfileView from "../components/WindProfileView";
import type { WindToolPageConfig } from "../components/WindToolPage";

/** Wind 公司画像：万得 MCP stock_get_company_profile（公司身份/主营经营/控制权治理/融资投向）。
 * 数据存储与刷新逻辑与「Wind一致预期」一致（最近日期优先快照 + force 强刷 + 历史回看 + 单独刷新）；
 * 展现交给 WindProfileView（顶部概览 + 四大类页签，明细表 / 主营构成 / 大股东等按形态专用排版） */
export default function WindProfilePage() {
  // config 必须 memo：页面常驻仅 display 切换，未 memo 会导致 refresh 重建 → 每次切菜单重复请求
  const config = useMemo<WindToolPageConfig>(
    () => ({
      title: "Wind 公司画像",
      apiUrl: "/api/wind-profile",
      refreshLabel: "刷新画像",
      emptyHint: "暂无公司画像数据（该次抓取失败，请刷新重试）",
      renderData: (data) => <WindProfileView data={data} />,
    }),
    []
  );
  return <WindToolPage config={config} />;
}

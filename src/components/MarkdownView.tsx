import { memo, type ReactElement, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";

// remarkGfm：表格等 GFM 语法；remarkBreaks：段落内单换行按换行显示（与改造前 pre-wrap 的表现一致）；
// remarkCjkFriendly：紧贴汉字且内侧为标点的强调（如 以**“全面向C”**为核心）CommonMark 不识别，** 会原样露出并错位配对
const remarkPlugins = [remarkGfm, remarkCjkFriendly, remarkBreaks];

/** ReactNode 的纯文本（表格单元格内只有文本、strong、code 等行内节点） */
function textOf(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf((node as ReactElement).props.children);
}

/** 数值/代码类短单元格（不含中文，可带涨/跌前缀） */
function isCompactCell(children: ReactNode): boolean {
  const text = textOf(children).trim().replace(/^[涨跌]\s*/, "");
  return text.length > 0 && text.length <= 24 && !/[\u4e00-\u9fff]/.test(text);
}

// 须为模块级常量：引用稳定，memo 才能跳过内容未变的消息（如输入框每次按键引起的父级重渲染）
const components: Components = {
  // 宽表在气泡内横向滚动，不撑破布局
  table: ({ node, ...props }) => (
    <div className="markdown-table-wrap">
      <table {...props} />
    </div>
  ),
  // 数值类单元格不折行：否则「涨 +1.89%」「+106,858.90（+16.45%）」等会被拆成两行
  td: ({ node, children, ...props }) => (
    <td {...props} className={isCompactCell(children) ? "nowrap" : undefined}>
      {children}
    </td>
  ),
  a: ({ node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  // 禁用外链图片自动加载，防止 AI 回复或外部资讯里的 Markdown 图片语法成为提示注入外发通道
  img: ({ alt }) => (
    <span style={{ color: "var(--td-text-color-secondary)" }}>
      {alt ? `[图片：${alt}]` : "[图片]"}
    </span>
  ),
};

/** Markdown 文本渲染（不解析内嵌 HTML，标签按字面显示），样式见 globals.css 的 .markdown-body */
const MarkdownView = memo(function MarkdownView({ content }: { content: string }) {
  return (
    <div className="markdown-body">
      <ReactMarkdown remarkPlugins={remarkPlugins} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
});

export default MarkdownView;

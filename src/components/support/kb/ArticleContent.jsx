import { useMemo } from "react";
import { sanitizeHtml } from "@/components/documents/render/renderModel";
import "./kbProse.css";

/**
 * An article's text. The server stores and serves allowlist-sanitized HTML; it is sanitized again here with the same
 * allowlist as the documents editor (no scripts, handlers or javascript: links) before it reaches the page.
 */
export default function ArticleContent({ html, className = "" }) {
  const clean = useMemo(() => sanitizeHtml(String(html || "")), [html]);
  return <div className={`kb-prose ${className}`} data-testid="article-content" dangerouslySetInnerHTML={{ __html: clean }} />;
}

import { useEffect, useId, useMemo, useRef } from "react";
import ReactQuill from "react-quill-new";
import "react-quill-new/dist/quill.snow.css";
import { editorValue, plainSpaces } from "@/components/documents/editor/quillHtml";
import { sanitizeHtml } from "@/components/documents/render/renderModel";
import "./kbProse.css";
import { useTranslation } from "@/i18n/react";

/**
 * The article body editor: the app's rich-text editor (react-quill-new, as the documents editor's text block) with the
 * formats a help article needs: headings, bold / italic / underline, lists, quotes, code, links. Stored html goes
 * through the documents editor's allowlist sanitizer before Quill loads it (Quill parses with innerHTML) and again on
 * the server when it is saved.
 */
const FORMATS = ["header", "bold", "italic", "underline", "list", "blockquote", "code-block", "code", "link"];

export default function KbEditor({ value, onChange, label: labelProp }) {
  const { t } = useTranslation("support");
  const label = labelProp ?? t("kb.editor.article_text");
  const own = useRef(null); // html this editor produced while typing (not re-sanitized, so the cursor stays put)
  const toolbarId = `kb-tb-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const html = useMemo(() => (value === own.current?.clean ? value : sanitizeHtml(value || "")), [value]);
  const quillRef = useRef(null);
  const modules = useMemo(() => ({
    toolbar: { container: `#${toolbarId}` },
    history: { delay: 800, maxStack: 200, userOnly: true },
    keyboard: { bindings: { tab: false } },
  }), [toolbarId]);
  useEffect(() => {
    const q = quillRef.current?.getEditor?.();
    if (!q) return;
    q.root.setAttribute("aria-label", label);
    q.root.setAttribute("aria-multiline", "true");
    q.root.setAttribute("role", "textbox");
  }, [label]);
  return (
    <div className="rounded-lg border border-line bg-surface-1" data-testid="kb-editor">
      <div id={toolbarId} role="toolbar" aria-label={t("kb.editor.toolbar")} className="ql-toolbar ql-snow rounded-t-lg border-0 border-b border-line">
        <span className="ql-formats">
          <select className="ql-header" defaultValue="" aria-label={t("kb.editor.text_style")}>
            <option value="2">{t("kb.editor.heading")}</option>
            <option value="3">{t("kb.editor.subheading")}</option>
            <option value="">{t("kb.editor.normal")}</option>
          </select>
        </span>
        <span className="ql-formats">
          <button type="button" className="ql-bold" aria-label={t("kb.editor.bold")} />
          <button type="button" className="ql-italic" aria-label={t("kb.editor.italic")} />
          <button type="button" className="ql-underline" aria-label={t("kb.editor.underline")} />
        </span>
        <span className="ql-formats">
          <button type="button" className="ql-list" value="ordered" aria-label={t("kb.editor.numbered")} />
          <button type="button" className="ql-list" value="bullet" aria-label={t("kb.editor.bulleted")} />
          <button type="button" className="ql-blockquote" aria-label={t("kb.editor.quote")} />
          <button type="button" className="ql-code-block" aria-label={t("kb.editor.code_block")} />
        </span>
        <span className="ql-formats">
          <button type="button" className="ql-link" aria-label={t("kb.editor.link")} />
          <button type="button" className="ql-clean" aria-label={t("kb.editor.clear")} />
        </span>
      </div>
      <div className="kb-prose min-h-[320px] [&_.ql-container]:border-0 [&_.ql-editor]:min-h-[320px]">
        <ReactQuill
          ref={quillRef}
          theme="snow"
          value={editorValue(value, own.current, html)}
          modules={modules}
          formats={FORMATS}
          placeholder={t("kb.editor.placeholder")}
          onChange={(next, _delta, source) => { if (source === "user") { const clean = plainSpaces(next); own.current = { raw: next, clean }; onChange(clean); } }}
        />
      </div>
    </div>
  );
}

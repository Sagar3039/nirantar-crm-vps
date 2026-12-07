/**
 * Rich text block (react-quill-new, Quill 2): bold, italic, underline, numbered / bulleted lists, links, alignment, plus a merge-tag
 * picker that inserts {{contact.first_name}} etc. at the cursor. The formatting toolbar sits in the dark settings bar
 * under the block while it is selected.
 *
 * Stored html is plain semantic html: <p>, <strong>, <em>, <u>, <a href>, <ol>/<ul><li>, and alignment as an inline
 * style (style="text-align: center"), so the renderer, PDF export and emails need no Quill CSS.
 */
import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { useEffect, useId, useMemo, useRef } from "react";
import ReactQuill from "react-quill-new";
import "react-quill-new/dist/quill.snow.css";
import { editorValue, plainSpaces } from "../quillHtml";
import "../documentEditor.css";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { applyToRichText, richTextToPlain } from "@/lib/aiAssistModel";
import { sanitizeHtml } from "../../render/renderModel";
import MergeTagPicker from "../MergeTagPicker";

// Alignment as inline styles instead of Quill's .ql-align-* classes (registered once, app-wide; only this editor uses Quill).
const Quill = ReactQuill.Quill;
if (Quill && !Quill.__docAlignStyle) {
  Quill.register(Quill.import("attributors/style/align"), true);
  Quill.__docAlignStyle = true;
}

const FORMATS = ["bold", "italic", "underline", "list", "link", "align"];

export default function TextBlock({ block, selected, readOnly, onChange }) {
  const { t } = useTranslation("documents");
  const quillRef = useRef(null);
  const rangeRef = useRef(null);
  // Quill re-writes some stored html when it loads it ("<p></p>" -> "<p><br></p>"). Show its version for that stored
  // value without saving a change, so the editor is not reset on every render.
  const normalized = useRef({ from: null, to: null });
  // Html this editor produced itself while the user typed. Anything else (stored drafts, templates, another tab's
  // save) is written by a browser and goes through the allowlist sanitizer before Quill parses it: Quill loads html
  // with innerHTML, so an <img onerror> in a stored block would run in the colleague's session.
  const ownHtml = useRef(null);
  const toolbarId = `doc-tb-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const rawHtml = block.html || "";
  const html = useMemo(() => (rawHtml === ownHtml.current?.clean ? rawHtml : sanitizeHtml(rawHtml)), [rawHtml]);
  const shown = editorValue(rawHtml, ownHtml.current, normalized.current.from === html ? normalized.current.to : html);

  const modules = useMemo(() => (readOnly
    ? { toolbar: false }
    : {
        toolbar: { container: `#${toolbarId}` },
        history: { delay: 800, maxStack: 200, userOnly: true },
        // Tab moves focus on to the next control instead of typing a tab character (keyboard users can leave the editor).
        keyboard: { bindings: { tab: false, indent: false, outdent: false, "remove tab": false } },
      }), [readOnly, toolbarId]);

  // Label Quill's own elements for screen readers.
  useEffect(() => {
    const q = quillRef.current?.getEditor?.();
    if (!q) return;
    q.root.setAttribute("aria-label", "Text");
    q.root.setAttribute("aria-multiline", "true");
    q.root.setAttribute("role", "textbox");
    // Ctrl+J in the editor opens this block's ✦ button (AiAssistProvider): Quill's box is not a plain text box.
    if (!readOnly) q.root.setAttribute("data-ai-assist-via", toolbarId);
    const box = q.theme?.tooltip?.textbox;
    if (box) {
      box.setAttribute("aria-label", "Link address");
      box.setAttribute("data-link", "https://example.com");
    }
  }, [readOnly, toolbarId]);

  const insertTag = (tag) => {
    const q = quillRef.current?.getEditor?.();
    if (!q) return;
    const text = `{{${tag}}}`;
    const range = rangeRef.current || { index: Math.max(0, q.getLength() - 1), length: 0 };
    if (range.length) q.deleteText(range.index, range.length, "user");
    q.insertText(range.index, text, "user");
    q.setSelection(range.index + text.length, 0, "user");
  };

  return (
    <>
      <div data-block-content className="doc-richtext">
        <ReactQuill
          ref={quillRef}
          theme="snow"
          value={shown}
          readOnly={readOnly}
          modules={modules}
          formats={FORMATS}
          placeholder={readOnly ? "" : t("editor.text.placeholder", { tag: "{{contact.first_name}}" })}
          onChange={(next, _delta, source) => {
            if (source === "user") {
              const clean = plainSpaces(next);
              ownHtml.current = { raw: next, clean };
              onChange({ html: clean }, { typing: true });
            }
            else normalized.current = { from: html, to: next };
          }}
          onChangeSelection={(range) => { if (range) rangeRef.current = range; }}
        />
      </div>
      {readOnly ? null : (
        // Quill binds to this toolbar once, so it stays mounted and is only hidden while the block is not selected.
        // ("ql-toolbar ql-snow" are repeated here because Quill adds them and React would otherwise drop them.)
        <div
          id={toolbarId}
          role="toolbar"
          aria-label={t("editor.text.toolbar")}
          className={cn("doc-qtoolbar ql-toolbar ql-snow", !selected && "doc-qtoolbar--hidden")}
        >
          <span className="ql-formats">
            <button type="button" className="ql-bold" aria-label={t("editor.text.bold")} />
            <button type="button" className="ql-italic" aria-label={t("editor.text.italic")} />
            <button type="button" className="ql-underline" aria-label={t("editor.text.underline")} />
          </span>
          <span className="ql-formats">
            <button type="button" className="ql-list" value="ordered" aria-label={t("editor.text.numbered")} />
            <button type="button" className="ql-list" value="bullet" aria-label={t("editor.text.bulleted")} />
          </span>
          <span className="ql-formats">
            <button type="button" className="ql-align" value="" aria-label={t("editor.text.left")} />
            <button type="button" className="ql-align" value="center" aria-label={t("editor.text.center")} />
            <button type="button" className="ql-align" value="right" aria-label={t("editor.text.right")} />
            <button type="button" className="ql-align" value="justify" aria-label={t("editor.text.justify")} />
          </span>
          <span className="ql-formats">
            <button type="button" className="ql-link" aria-label={t("editor.text.link")} />
            <button type="button" className="ql-clean" aria-label={t("editor.text.clear")} />
          </span>
          <span className="ql-formats">
            <MergeTagPicker onPick={insertTag} />
          </span>
          <span className="ql-formats">
            {/* The AI reads and writes plain text; the result goes back as paragraphs ("Add Below" keeps the formatting). */}
            <AiAssistMenu value={richTextToPlain(html)} onChange={(v) => onChange({ html: sanitizeHtml(applyToRichText(html, v)) })} surface="documents" channel="general" />
          </span>
        </div>
      )}
    </>
  );
}

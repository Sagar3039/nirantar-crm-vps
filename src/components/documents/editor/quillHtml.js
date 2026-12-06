/**
 * Html from the rich-text editors (react-quill-new on Quill 2). Quill 2's getSemanticHTML writes every space as
 * "&nbsp;", so stored text would never wrap in the renderer, PDF export or emails. Stored html keeps plain spaces, as
 * Quill 1 wrote it.
 */
export const plainSpaces = (html) => String(html ?? "").replace(/&nbsp;/g, " ");

/**
 * What to hand the editor as its value. Quill compares the value with the html it last emitted (with "&nbsp;"); the
 * stored copy has plain spaces, so the editor's own html is passed back unchanged, or it would reset the cursor on
 * every key. own = { raw, clean } from the editor's last user edit.
 */
export const editorValue = (stored, own, fallback) => (own && stored === own.clean ? own.raw : fallback);

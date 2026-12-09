/**
 * For page tests that render a screen in Spanish: finds English interface text that is still on the page.
 *
 *   const left = englishLeft(document.body, { allow: ['Jane Doe', 'Implant plan'] });
 *   check('no English left', left.length === 0, JSON.stringify(left));
 *
 * Looks at the visible text (text nodes outside <script>/<style>, <option> labels included) and at the attributes a
 * person meets: placeholder, aria-label, title, alt. A piece counts as English when it holds one of the common English
 * interface words below (none of them is also a Spanish word). `allow` lists what may stay as typed: brands and the
 * customer's own data (names, deal titles, pipeline and stage names, tags, notes). An allowed text is removed before
 * the words are checked, so "Mover Jane Doe" passes with allow ['Jane Doe'].
 */
export const ENGLISH_UI_WORDS = new Set(`
add added adding all and appointment appointments are assign assigned back book booked booking by
cancel cancelled change changes choose clear close completed contact contacts could create created
date day days default delete deleted details done due edit edited empty failed filter filters first
for from have here hide import into is keep last later list load loaded loading lost mark meeting
minutes more move moved name new next nothing note notes of on only open opportunities opportunity
optional overdue past permission pick pipeline pipelines press previous reason remove reopen reset
save saved saving search select send set show sort stage stages start status tag tags task tasks
the there these they this time title to today try unassigned unknown until untitled up upcoming
update updated value view was were will with won yet you your
`.trim().split(/\s+/));

const ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];

/** Every piece of text a person sees or hears on `root`: [{ where, text }]. */
export function pageTexts(root) {
  const out = [];
  const doc = root.ownerDocument || root;
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const p = n.parentElement;
    if (!p || p.closest('script,style,noscript,[hidden],[aria-hidden="true"]')) continue;
    const s = n.nodeValue.replace(/\s+/g, ' ').trim();
    if (s) out.push({ where: p.tagName.toLowerCase(), text: s });
  }
  for (const el of root.querySelectorAll(ATTRS.map((a) => `[${a}]`).join(','))) {
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v && v.trim()) out.push({ where: `${el.tagName.toLowerCase()}@${a}`, text: v.trim() });
    }
  }
  return out;
}

/** The English words in one piece of text, after the allowed texts are taken out. */
export function englishWords(text, allow = []) {
  let s = ` ${text} `;
  for (const a of [...allow].filter(Boolean).sort((x, y) => y.length - x.length)) s = s.split(a).join(' ');
  return (s.match(/[A-Za-z][A-Za-z']*/g) || []).filter((w) => ENGLISH_UI_WORDS.has(w.toLowerCase()));
}

/** The pieces of text on `root` that are still English: [{ where, text, words }]. */
export function englishLeft(root, { allow = [] } = {}) {
  const seen = new Set();
  const left = [];
  for (const p of pageTexts(root)) {
    // Time-zone identifiers ("America/New York", "Europe/Isle of Man") are standard names, never translated.
    if (/^[A-Z][A-Za-z]+(\/[A-Z][A-Za-z_' -]+)+$/.test(String(p.text).trim())) continue;
    const words = englishWords(p.text, allow);
    const key = `${p.where}|${p.text}`;
    if (words.length && !seen.has(key)) { seen.add(key); left.push({ ...p, words }); }
  }
  return left;
}

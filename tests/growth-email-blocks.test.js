import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBlock, renderBlocksToHtml, safeUrl, moveBlock, duplicateBlock, BLOCK_TYPES, starterBlocks } from '../src/components/marketing/emailBlocks.js';

describe('email block builder', () => {
  it('renders every block type into table-based HTML', () => {
    const html = renderBlocksToHtml(BLOCK_TYPES.map((t) => createBlock(t.type)), {});
    assert.match(html, /^<!doctype html>/);
    assert.match(html, /<table role="presentation"/);
    assert.match(html, /Your headline/);
    assert.match(html, /\{\{unsubscribe_link\}\}/); // footer
    assert.match(html, /Hi \{\{first_name\}\},<br><br>/); // merge tags survive, newlines become <br>
  });

  it('escapes text and drops unsafe links / images', () => {
    const html = renderBlocksToHtml([
      { id: '1', type: 'text', text: '<script>alert(1)</script>' },
      { id: '2', type: 'button', label: 'Go', url: 'javascript:alert(1)' },
      { id: '3', type: 'image', url: 'data:image/png;base64,xx', alt: 'x' },
      { id: '4', type: 'image', url: 'https://cdn.example.com/a.png', alt: '"><b>', link: 'https://example.com' },
    ], { background: 'red;}', font: 'x</style>' });
    assert.ok(!html.includes('<script>'));
    assert.ok(!html.includes('javascript:'));
    assert.ok(!html.includes('data:image'));
    assert.match(html, /src="https:\/\/cdn\.example\.com\/a\.png" alt="&quot;&gt;&lt;b&gt;"/);
    assert.match(html, /background:#f4f5f7/); // invalid colour falls back
    assert.ok(!html.includes('</style>'));
  });

  it('safeUrl allows http(s), mailto and merge tags only', () => {
    assert.equal(safeUrl('https://a.com/x'), 'https://a.com/x');
    assert.equal(safeUrl('mailto:a@b.com'), 'mailto:a@b.com');
    assert.equal(safeUrl('{{trigger_link.abc}}'), '{{trigger_link.abc}}');
    assert.equal(safeUrl('javascript:alert(1)'), '');
    assert.equal(safeUrl('ftp://a.com'), '');
  });

  it('reorders and duplicates blocks', () => {
    const blocks = starterBlocks();
    const moved = moveBlock(blocks, 0, 1);
    assert.equal(moved[1].id, blocks[0].id);
    assert.equal(moveBlock(blocks, 0, -1), blocks);
    const copy = duplicateBlock(blocks[0]);
    assert.notEqual(copy.id, blocks[0].id);
    assert.equal(copy.text, blocks[0].text);
  });
});

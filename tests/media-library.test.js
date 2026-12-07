/**
 * Media Storage (GoHighLevel rebuild): the library's pure rules (src/components/marketing/media/mediaModel.js) -
 * sorting, type filter, search across folders, the folder tree and breadcrumbs, duplicate names, upload validation,
 * folder uploads, bulk move / delete plans - plus source checks that the page, the picker and the rules agree.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as M from '../src/components/marketing/media/mediaModel.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(path.join(root, p), 'utf8');
const MB = 1024 * 1024;

const folders = [
  { id: 'brand', name: 'Brand', parent: 'root', created_at: '2026-01-01T00:00:00Z' },
  { id: 'logos', name: 'Logos', parent: 'brand', created_at: '2026-02-01T00:00:00Z' },
  { id: 'old', name: 'Old logos', parent: 'logos', created_at: '2026-03-01T00:00:00Z' },
  { id: 'ads', name: 'Ads 2026', parent: 'root', created_at: '2026-04-01T00:00:00Z' },
  { id: 'lost', name: 'Lost child', parent: 'deleted-folder' },
];
const files = [
  { id: 'a', name: 'hero.jpg', folder: 'root', content_type: 'image/jpeg', size: 300, created_at: '2026-05-01T00:00:00Z', updated_at: '2026-06-01T00:00:00Z', tags: ['summer', 'banner'] },
  { id: 'b', name: 'Logo.png', folder: 'logos', content_type: 'image/png', size: 100, created_at: '2026-05-02T00:00:00Z' },
  { id: 'c', name: 'promo.mp4', folder: 'ads', content_type: 'video/mp4', size: 5000, created_at: '2026-05-03T00:00:00Z', updated_at: '2026-05-04T00:00:00Z' },
  { id: 'd', name: 'jingle.mp3', folder: 'root', content_type: 'audio/mpeg', size: 900, created_at: '2026-04-01T00:00:00Z' },
  { id: 'e', name: 'Price list.pdf', folder: 'root', content_type: 'application/pdf', size: 50, created_at: '2026-03-01T00:00:00Z' },
  { id: 'f', name: 'dance.gif', folder: 'root', content_type: 'image/gif', size: 70, created_at: '2026-02-01T00:00:00Z' },
  { id: 'g', name: 'backup.zip', folder: 'root', content_type: 'application/zip', size: 10, created_at: '2026-01-01T00:00:00Z' },
  { id: 'h', name: 'Logo 2.png', folder: 'old', content_type: 'image/png', size: 120, created_at: '2026-05-05T00:00:00Z', attribution: { provider: 'pexels', author: 'Joey Farina' } },
  { id: 'i', name: 'orphan.png', folder: 'gone-folder', content_type: 'image/png', size: 1, created_at: '2026-01-02T00:00:00Z' },
];

describe('Media Storage: type filter (All, Images, Videos, Audio, Documents, GIFs, Others)', () => {
  it('has exactly the GoHighLevel filters', () => {
    assert.deepEqual(M.TYPE_FILTERS.map((t) => t.label), ['All', 'Images', 'Videos', 'Audio', 'Documents', 'GIFs', 'Others']);
  });
  it('puts each file in one bucket; GIFs are not "Images", zips are "Others"', () => {
    const t = Object.fromEntries(files.map((f) => [f.id, M.fileType(f)]));
    assert.deepEqual(t, { a: 'image', b: 'image', c: 'video', d: 'audio', e: 'document', f: 'gif', g: 'other', h: 'image', i: 'image' });
    assert.equal(M.fileType({ content_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'document');
    assert.equal(M.fileType({ content_type: 'text/csv' }), 'document');
    assert.equal(M.fileType({ content_type: '' }), 'other');
  });
  it('a picker that wants images also takes GIFs; "document" takes everything that is not media', () => {
    assert.ok(M.matchesAccept({ content_type: 'image/gif' }, 'image'));
    assert.ok(!M.matchesAccept({ content_type: 'video/mp4' }, 'image'));
    assert.ok(M.matchesAccept({ content_type: 'application/zip' }, 'document'));
    assert.ok(M.matchesAccept({ content_type: 'video/mp4' }, 'any'));
  });
});

describe('Media Storage: sorting (modified / created / name / size, both ways)', () => {
  const ids = (list) => list.map((f) => f.id).join('');
  const top = files.filter((f) => f.folder === 'root');
  it('defaults to "Modified: Newest First" and offers the GoHighLevel sort list', () => {
    assert.equal(M.DEFAULT_SORT, 'modified_desc');
    assert.equal(M.SORT_OPTIONS[0].label, 'Modified: Newest First');
    assert.equal(M.SORT_OPTIONS.length, 8);
  });
  it('modified uses updated_at, falling back to created_at', () => {
    assert.equal(ids(M.sortItems(top, 'modified_desc')), 'adefg');
    assert.equal(ids(M.sortItems(top, 'modified_asc')), 'gfeda');
  });
  it('created, name (natural, case-insensitive) and size', () => {
    assert.equal(ids(M.sortItems(top, 'created_desc')), 'adefg');
    assert.equal(ids(M.sortItems([{ id: '1', name: 'img10.png' }, { id: '2', name: 'Img2.png' }, { id: '3', name: 'a.png' }], 'name_asc')), '321');
    // names: hero.jpg (a), jingle.mp3 (d), Price list.pdf (e), dance.gif (f), backup.zip (g)
    assert.equal(ids(M.sortItems(top, 'name_asc')), 'gfade');
    assert.equal(ids(M.sortItems(top, 'name_desc')), 'edafg');
    // sizes: a 300, d 900, e 50, f 70, g 10
    assert.equal(ids(M.sortItems(top, 'size_desc')), 'dafeg');
    assert.equal(ids(M.sortItems(top, 'size_asc')), 'gefad');
  });
  it('ties keep a stable order (name, then id) and an unknown sort key falls back', () => {
    const same = [{ id: 'z', name: 'b', size: 1 }, { id: 'y', name: 'a', size: 1 }, { id: 'x', name: 'a', size: 1 }];
    assert.equal(ids(M.sortItems(same, 'size_desc')), 'xyz');
    assert.deepEqual(M.parseSort('bogus'), { field: 'modified', dir: 'desc' });
  });
});

describe('Media Storage: search across all folders, by name and tags', () => {
  it('without a search, a folder shows only its own files (orphans of a deleted folder show at the top)', () => {
    assert.deepEqual(M.visibleFiles(files, { folder: 'logos', folders }).map((f) => f.id), ['b']);
    assert.ok(M.visibleFiles(files, { folder: 'root', folders }).some((f) => f.id === 'i'));
  });
  it('a search looks in every folder and matches every word, tags and accents included', () => {
    assert.deepEqual(M.visibleFiles(files, { folder: 'ads', search: 'logo', folders, sort: 'name_asc' }).map((f) => f.id), ['h', 'b']);
    assert.deepEqual(M.visibleFiles(files, { search: 'summer banner', folders }).map((f) => f.id), ['a']);
    assert.deepEqual(M.visibleFiles(files, { search: 'joey', folders }).map((f) => f.id), ['h'], "the stock photographer's name");
    assert.ok(M.matchesSearch({ name: 'Café menu.pdf' }, 'cafe MENU'));
    assert.ok(!M.matchesSearch({ name: 'hero.jpg' }, 'hero banner'));
  });
  it('the type filter applies to searches too, and folders are hidden while a typed search runs', () => {
    assert.deepEqual(M.visibleFiles(files, { search: 'o', type: 'video', folders }).map((f) => f.id), ['c']);
    assert.deepEqual(M.visibleFolders(folders, { search: 'logo' }).map((f) => f.id).sort(), ['logos', 'old']);
    assert.deepEqual(M.visibleFolders(folders, { search: 'logo', type: 'image' }), []);
    assert.deepEqual(M.visibleFolders(folders, { folder: 'root', type: 'image', sort: 'name_asc' }).map((f) => f.id), ['ads', 'brand', 'lost']);
  });
});

describe('Media Storage: folders, breadcrumbs and the tree', () => {
  it('breadcrumbs start at "Folders" and walk down to the open folder', () => {
    assert.deepEqual(M.breadcrumbs(folders, 'old').map((c) => c.name), ['Folders', 'Brand', 'Logos', 'Old logos']);
    assert.deepEqual(M.breadcrumbs(folders, 'root').map((c) => c.id), ['root']);
    assert.deepEqual(M.breadcrumbs(folders, 'nope').map((c) => c.id), ['root']);
  });
  it('survives a cycle in stored data and treats a folder with a missing parent as top level', () => {
    const loop = [{ id: 'x', name: 'X', parent: 'y' }, { id: 'y', name: 'Y', parent: 'x' }];
    assert.ok(M.folderPath(loop, 'x').length <= 2);
    assert.ok(M.childFolders(folders, 'root').some((f) => f.id === 'lost'));
  });
  it('descendants, and a folder can never move into itself or anything inside it', () => {
    assert.deepEqual([...M.descendantIds(folders, 'brand')].sort(), ['brand', 'logos', 'old']);
    assert.equal(M.canMoveFolderTo(folders, 'brand', 'old'), false);
    assert.equal(M.canMoveFolderTo(folders, 'brand', 'brand'), false);
    assert.equal(M.canMoveFolderTo(folders, 'old', 'root'), true);
    assert.equal(M.canMoveFolderTo(folders, 'logos', 'ads'), true);
  });
  it('the "Move to" tree lists folders depth-first and leaves out the folder being moved', () => {
    assert.deepEqual(M.folderTree(folders).map((x) => `${x.depth}:${x.name}`), ['0:Folders (top level)', '1:Ads 2026', '1:Brand', '2:Logos', '3:Old logos', '1:Lost child']);
    assert.deepEqual(M.folderTree(folders, { exclude: 'logos' }).map((x) => x.id), ['root', 'ads', 'brand', 'lost']);
  });
  it('folder counts include everything inside, at any depth', () => {
    const s = M.folderStats(folders, files);
    assert.deepEqual(s.get('brand'), { files: 2, bytes: 220, folders: 2 });
    assert.deepEqual(s.get('old'), { files: 1, bytes: 120, folders: 0 });
  });
});

describe('Media Storage: duplicate names', () => {
  it('numbers a taken name before the extension, case-insensitively, and keeps counting', () => {
    assert.equal(M.uniqueName('Logo.png', ['logo.png']), 'Logo (1).png');
    assert.equal(M.uniqueName('Logo (1).png', ['Logo.png', 'Logo (1).png']), 'Logo (2).png');
    assert.equal(M.uniqueName('README', ['README']), 'README (1)');
    assert.equal(M.uniqueName('archive.tar.gz', ['archive.tar.gz']), 'archive.tar (1).gz');
    assert.equal(M.uniqueName('new.png', ['old.png']), 'new.png');
  });
  it('several new files at once are unique against the folder and each other', () => {
    assert.deepEqual(M.assignUniqueNames(['a.png', 'a.png', 'b.png'], ['a.png']), ['a (1).png', 'a (2).png', 'b.png']);
  });
  it('names never contain slashes or control characters and stay a sane length', () => {
    assert.equal(M.cleanName('  two\tspaces / slash\\back  '), 'two spaces - slash-back');
    assert.equal(M.cleanName(''), 'file');
    const long = M.cleanName(`${'x'.repeat(300)}.png`);
    assert.equal(long.length, 200);
    assert.ok(long.endsWith('.png'));
  });
});

describe('Media Storage: upload validation (types, per-type limits, plan limit)', () => {
  const f = (name, type, size) => ({ name, type, size });
  it('limits match storage.rules: videos 500 MB, audio 100 MB, the rest 50 MB', () => {
    assert.deepEqual([M.SIZE_LIMITS.video, M.SIZE_LIMITS.audio, M.SIZE_LIMITS.image, M.SIZE_LIMITS.document], [500 * MB, 100 * MB, 50 * MB, 50 * MB]);
    const rules = src('storage.rules');
    assert.match(rules, /video\/\.\*'\) && request\.resource\.size <= 500 \* 1024 \* 1024/);
    assert.match(rules, /audio\/\.\*'\) && request\.resource\.size <= 100 \* 1024 \* 1024/);
    assert.match(rules, /request\.resource\.size <= 50 \* 1024 \* 1024/);
    for (const t of [...M.DOCUMENT_TYPES, ...M.OTHER_TYPES]) assert.ok(rules.includes(`'${t}'`), `storage.rules accepts ${t}`);
  });
  it('accepts what fits, refuses empty, too large and unsupported files with a reason', () => {
    assert.deepEqual(M.validateUpload(f('clip.mp4', 'video/mp4', 400 * MB)), { ok: true, contentType: 'video/mp4', type: 'video' });
    assert.match(M.validateUpload(f('photo.png', 'image/png', 60 * MB)).error, /photo\.png is 60\.0 MB\. Image files can be at most 50\.0 MB/);
    assert.match(M.validateUpload(f('empty.txt', 'text/plain', 0)).error, /empty/);
    assert.match(M.validateUpload(f('page.html', 'text/html', 10)).error, /\.html files can't be stored/);
    assert.match(M.validateUpload(f('setup.exe', 'application/x-msdownload', 10)).error, /can't be stored/);
    assert.match(M.validateUpload(f('clip.mp4', 'video/mp4', 10), { accept: 'image' }).error, /not an image/);
  });
  it('fills in a missing browser type from the extension (Windows often sends none)', () => {
    assert.equal(M.contentTypeOf({ name: 'notes.md', type: '' }), 'text/markdown');
    assert.equal(M.contentTypeOf({ name: 'deck.pptx', type: 'application/octet-stream' }), 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
    assert.ok(M.validateUpload(f('deck.pptx', '', 100)).ok);
  });
  it('the plan limit: unlimited when none; refuses what does not fit', () => {
    assert.deepEqual(M.checkQuota(10, 1e12, null), { ok: true, remaining: Infinity });
    assert.deepEqual(M.checkQuota(90, 20, 100), { ok: false, remaining: 10 });
    assert.equal(M.usageView(50, 100).percent, 50);
    assert.equal(M.usageView(90, 100).tone, 'warn');
    assert.equal(M.usageView(150, 100).tone, 'full');
    assert.equal(M.usageView(5, -1).unlimited, true);
  });
});

describe('Media Storage: Upload folder keeps its structure', () => {
  it('turns relative paths into the folders to create, parents first', () => {
    assert.deepEqual(M.folderChain('Trip/Day 1/a.jpg'), ['Trip', 'Day 1']);
    assert.deepEqual(M.folderChain('a.jpg'), []);
    assert.deepEqual(M.folderPlan(['Trip/Day 2/b.jpg', 'Trip/Day 1/a.jpg', 'Trip/c.jpg', 'x.png']), ['Trip', 'Trip/Day 1', 'Trip/Day 2']);
  });
  it('reuses folders that already exist under the target (any case) and creates only the rest', () => {
    const plan = M.planFolderUpload(['brand/logos/new/a.png', 'brand/b.png', 'Fresh/c.png'], folders, 'root');
    assert.deepEqual([...plan.existing], [['brand', 'brand'], ['brand/logos', 'logos']]);
    assert.deepEqual(plan.create.map((c) => `${c.parentPath}>${c.name}`), ['>Fresh', 'brand/logos>new']);
  });
});

describe('Media Storage: bulk move and delete', () => {
  it('move: renames on a clash, skips no-ops and folders going into themselves', () => {
    const plan = M.planMove({ fileIds: ['h', 'b'], folderIds: ['brand', 'ads'], target: 'logos', files, folders });
    assert.deepEqual(plan.files, [{ id: 'h', name: 'Logo 2.png', renamed: false }]);
    assert.deepEqual(plan.folders, [{ id: 'ads', name: 'Ads 2026', renamed: false }]);
    assert.deepEqual(plan.skipped.map((s) => `${s.kind}:${s.id}`).sort(), ['file:b', 'folder:brand']);
    const clash = M.planMove({ fileIds: ['h'], target: 'root', files: [...files, { id: 'z', name: 'Logo 2.png', folder: 'root' }], folders });
    assert.deepEqual(clash.files, [{ id: 'h', name: 'Logo 2 (1).png', renamed: true }]);
    const gone = M.planMove({ fileIds: ['a'], target: 'deleted', files, folders });
    assert.equal(gone.files.length, 0);
    assert.match(gone.skipped[0].reason, /no longer exists/);
  });
  it('delete: a folder takes everything inside it; folders go deepest first', () => {
    const plan = M.planDelete({ fileIds: ['a'], folderIds: ['brand'], files, folders });
    assert.deepEqual(plan.files.map((f) => f.id).sort(), ['a', 'b', 'h']);
    assert.deepEqual(plan.folders, ['old', 'logos', 'brand']);
    assert.equal(plan.bytes, 520);
  });
  it('shift-click selects the range between the anchor and the clicked item', () => {
    const order = ['folder:a', 'file:1', 'file:2', 'file:3'];
    assert.deepEqual([...M.rangeSelect(order, 'file:3', 'folder:a', new Set())].sort(), [...order].sort());
    assert.deepEqual(M.parseSelectionKey('file:abc:def'), { kind: 'file', id: 'abc:def' });
  });
});

describe('Media Storage: formatting and the picker hand-off', () => {
  it('formats sizes, dimensions, durations and stock attribution', () => {
    assert.equal(M.formatBytes(1536), '1.5 KB');
    assert.equal(M.formatDimensions({ width: 1920, height: 1080 }), '1920 × 1080');
    assert.equal(M.formatDuration(3725), '1:02:05');
    assert.equal(M.formatDuration(65), '1:05');
    assert.equal(M.attributionText({ provider: 'pexels', author: 'Joey Farina' }), 'Photo by Joey Farina on Pexels');
  });
  it('every picker gets the same shape back', () => {
    assert.deepEqual(M.pickedFile({ id: 'x', url: 'u', name: 'n.png', content_type: 'image/png', size_bytes: 5, width: 10, height: 20, storage_path: 'accounts/a/media/root/1_n.png', tags: ['t'] }),
      { id: 'x', url: 'u', name: 'n.png', content_type: 'image/png', size: 5, width: 10, height: 20, storage_path: 'accounts/a/media/root/1_n.png' });
  });
});

describe('Media Storage: wiring (page, picker everywhere, no dead controls)', () => {
  const lib = src('src/components/marketing/media/MediaLibrary.jsx');
  it('the page is the shared library with the GoHighLevel header and toolbar', () => {
    // The labels live in the English dictionary since the page was translated (marketing:media.*).
    const words = lib + JSON.stringify(JSON.parse(src('src/i18n/resources/en/marketing/media.json')));
    const page = src('src/pages/account/AccountMediaStorage.jsx');
    assert.match(page, /<MediaLibrary[^>]*variant="page"/);
    for (const label of ['Connect Canva', 'Connect Drive', 'Create an image with AI', 'New folder', 'More upload options', 'More actions', 'Upload Folder', 'Import from URL', 'Select All', 'Download All in This Folder', 'Storage Usage', 'Search the entire media library or explore stock images.', 'No media files found', 'Grid view', 'List view']) {
      assert.ok(words.includes(label), `MediaLibrary has "${label}"`);
    }
    for (const source of ['My Media', 'Stock Images', 'Google Drive', 'Canva']) assert.ok(lib.includes(`label: "${source}"`), source);
  });
  it('the picker uses the same library and every builder still opens it', () => {
    assert.match(src('src/components/marketing/MediaPicker.jsx'), /<MediaLibrary[^>]*variant="picker"/);
    for (const f of ['src/components/marketing/EmailBuilder.jsx', 'src/components/marketing/memberships/CourseBuilder.jsx', 'src/components/documents/editor/DocumentEditor.jsx', 'src/components/automation/actionFields/MessageComposer.jsx', 'src/components/sites/editorControls.jsx', 'src/components/conversations/ChatThread.jsx']) {
      assert.match(src(f), /<MediaPicker/, f);
    }
    assert.match(src('src/components/conversations/ChatThread.jsx'), /Choose from Media Storage/);
  });
  it('outside services fail closed: their buttons open the "not set up" explanation instead of doing nothing', () => {
    for (const which of ['drive', 'canva', 'ai']) assert.match(lib, new RegExp(`if \\(!configured\\("${which}"\\)\\) return setSetup\\("${which}"\\)`));
    const dialogs = src('src/components/marketing/media/MediaDialogs.jsx');
    for (const key of ['PEXELS_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_PICKER_API_KEY', 'CANVA_CLIENT_ID']) assert.ok(dialogs.includes(key), key);
    assert.ok(!/coming soon/i.test(lib + dialogs + src('src/components/marketing/media/MediaSources.jsx')));
  });
  it('no outside key is ever in the browser bundle: stock, AI, Drive and Canva go through the mediaLibrary callable', () => {
    const api = src('src/components/marketing/media/mediaApi.js');
    assert.match(api, /call\("mediaLibrary"/);
    assert.doesNotMatch(api + src('src/components/marketing/media/integrations.js'), /api\.pexels\.com|api\.openai\.com|api\.canva\.com/);
  });
});

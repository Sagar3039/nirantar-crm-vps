/** Conversations attachments: what kind of player / link each received or sent file gets (src/lib/conversationMediaModel.js). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/lib/conversationMediaModel.js';

const TW = 'https://api.twilio.com/2010-04-01/Accounts/AC00000000000000000000000000000001/Messages/MM00000000000000000000000000000002/Media/ME00000000000000000000000000000003';
const VPS = '/api/v1/files/accounts/acc1/conversations/inbound/mms/MM1/1_abc_attachment-1.jpeg';

describe('attachmentKind', () => {
  it('pictures, videos, audio and other files by content type', () => {
    assert.equal(C.attachmentKind({ url: VPS, path: 'x', content_type: 'image/jpeg' }), 'image');
    assert.equal(C.attachmentKind({ url: VPS, path: 'x', content_type: 'image/gif' }), 'image');
    assert.equal(C.attachmentKind({ url: VPS, path: 'x', content_type: 'video/mp4' }), 'video');
    assert.equal(C.attachmentKind({ url: VPS, path: 'x', content_type: 'audio/amr' }), 'audio');
    assert.equal(C.attachmentKind({ url: VPS, path: 'x', content_type: 'audio/ogg' }), 'audio');
    assert.equal(C.attachmentKind({ url: VPS, path: 'x', content_type: 'application/pdf' }), 'file');
    assert.equal(C.attachmentKind({ url: VPS, path: 'x', content_type: 'image/svg+xml' }), 'file');
  });
  it('without a type the file name decides; a sniffed-out octet-stream stays a file unless the name says otherwise', () => {
    assert.equal(C.attachmentKind({ url: 'https://x.test/a.png' }), 'image');
    assert.equal(C.attachmentKind({ url: 'https://x.test/a.mp4' }), 'video');
    assert.equal(C.attachmentKind({ url: 'https://x.test/f', name: 'note.m4a' }), 'audio');
    assert.equal(C.attachmentKind({ url: 'https://x.test/f', content_type: 'application/octet-stream', name: 'x.bin' }), 'file');
  });
  it('Twilio links are never shown directly: pending until copied, unavailable once the copy failed or Twilio deleted them', () => {
    assert.equal(C.attachmentKind({ url: TW, content_type: 'image/jpeg' }), 'pending');
    assert.equal(C.attachmentKind({ url: TW, content_type: 'image/jpeg', fetch_error: 'Twilio answered 500.' }), 'unavailable');
    assert.equal(C.attachmentKind({ url: TW, content_type: 'image/jpeg', provider_gone: true }), 'unavailable');
    assert.equal(C.attachmentKind({ name: 'Photo.jpg', wa_media_id: 'M1' }), 'pending');
    assert.equal(C.attachmentKind({ name: 'x' }), 'unavailable');
    assert.equal(C.attachmentKind(null), 'unavailable');
  });
});

describe('needsServerCopy / isProviderUrl', () => {
  it('asks the server only for items still on Twilio / Meta that were not reported gone', () => {
    assert.equal(C.needsServerCopy([{ url: TW }]), true);
    assert.equal(C.needsServerCopy([{ wa_media_id: 'M1' }]), true);
    assert.equal(C.needsServerCopy([{ url: TW, provider_gone: true }]), false);
    assert.equal(C.needsServerCopy([{ url: VPS, path: 'x' }, { url: 'https://firebasestorage.googleapis.com/x' }]), false);
    assert.equal(C.needsServerCopy(undefined), false);
    assert.equal(C.isProviderUrl(TW), true);
    assert.equal(C.isProviderUrl('https://api.twilio.com.evil.test/x'), false);
    assert.equal(C.isProviderUrl('not a url'), false);
  });
});

describe('fileHref / isVpsFile / canPlayInBrowser', () => {
  it('relative CRM file links go to the API origin; absolute links are kept', () => {
    assert.equal(C.fileHref(VPS, 'https://crm.example.test/api'), `https://crm.example.test${VPS}`);
    assert.equal(C.fileHref(VPS, ''), VPS);
    assert.equal(C.fileHref(VPS, 'http://localhost:8080'), `http://localhost:8080${VPS.slice(4)}`);
    assert.equal(C.fileHref('https://cdn.test/a.png', 'https://crm.example.test/api'), 'https://cdn.test/a.png');
    assert.equal(C.fileHref('//evil.test/x', 'https://crm.example.test/api'), '//evil.test/x');
    assert.equal(C.isVpsFile(VPS), true);
    assert.equal(C.isVpsFile('https://crm.example.test/api/v1/files/accounts/a/media/x.png'), true);
    assert.equal(C.isVpsFile(TW), false);
  });
  it('phone voice-note formats get a download instead of a player', () => {
    assert.equal(C.canPlayInBrowser('audio/amr'), false);
    assert.equal(C.canPlayInBrowser('audio/3gpp'), false);
    assert.equal(C.canPlayInBrowser('audio/mpeg'), true);
    assert.equal(C.canPlayInBrowser('audio/ogg; codecs=opus'), true);
  });
  it('labels', () => {
    assert.equal(C.attachmentLabel({ name: ' a.png ' }), 'a.png');
    assert.equal(C.attachmentLabel({}, 2), 'Attachment 3');
  });
});

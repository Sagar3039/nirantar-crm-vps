/**
 * Email in Conversations: who the workspace's own email goes out as (composer "From"), the note under a received email,
 * and no email provider's name or raw text in the composer.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { workspaceSender, inboundEmailNote } from '../src/lib/workspaceEmail.js';
import { friendlySendError } from '../src/lib/errorMessage.js';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('email in Conversations', () => {
  it('shows the address that is really used, never the placeholder default', () => {
    assert.deepEqual(workspaceSender({ effective_from: 'hello@acme.in', from_email: 'old@acme.in' }), { address: 'hello@acme.in', problem: '' });
    assert.deepEqual(workspaceSender({ from_email: ' team@acme.in ' }), { address: 'team@acme.in', problem: '' });
    assert.deepEqual(workspaceSender({ from_email: 'no-reply@example.com', problem: "Email isn't set up yet." }), { address: '', problem: "Email isn't set up yet." });
    assert.deepEqual(workspaceSender(null), { address: '', problem: '' });
  });

  it('says when a received email is automatic or its sender could not be verified', () => {
    assert.match(inboundEmailNote({ auto_reply: 'auto_reply' }), /Automatic reply/);
    assert.match(inboundEmailNote({ auto_reply: 'bounce', sender_verified: false }), /Delivery failure/);
    assert.match(inboundEmailNote({ sender_verified: false }), /Sender not verified/);
    assert.equal(inboundEmailNote({ sender_verified: undefined, auto_reply: '' }), '');
    assert.equal(inboundEmailNote(null), '');
  });

  it('the composer names the workspace, not a provider', () => {
    const src = read('src/components/conversations/ChatThread.jsx');
    assert.doesNotMatch(src, /sendgrid/i);
    assert.match(src, /<EmailFromPicker/); // the From picker (own mailbox, verified senders, the workspace default)
    assert.match(src, /useWorkspaceEmail\(accountId/);
  });

  it('raw AWS errors become plain sentences', () => {
    const say = (m) => friendlySendError(new Error(m), 'email').message;
    for (const raw of [
      'AWS SES: Sending paused for this account. [500]', 'MessageRejected: Address is on the suppression list', 'AccessDeniedException: x',
      'User: arn:aws:iam::1:user/x is not authorized to perform: ses:SendEmail', 'getaddrinfo ENOTFOUND email.ap-southeast-2.amazonaws.com',
    ]) {
      const text = say(raw);
      assert.match(text, /This email couldn't be sent because the email service/, raw);
      assert.doesNotMatch(text, /AWS|arn:|Rejected|Denied/, raw);
    }
    assert.match(say('Email address is not verified. The following identities failed the check in region AP-SOUTHEAST-2: a@b.co'), /sender address isn't verified/);
    assert.equal(say('This contact has no email address.'), 'This contact has no email address.');
    assert.equal(say('Wallet balance is too low, so sending is paused. Add funds in Settings → Billing → Wallet.'), 'Wallet balance is too low, so sending is paused. Add funds in Settings → Billing → Wallet.');
  });
});

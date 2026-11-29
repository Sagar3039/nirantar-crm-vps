// node --test migration/auth/verify-scrypt.test.mjs
// Uses ONLY synthetic users and the public example from github.com/firebase/scrypt - never real exported data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, scryptSync, createCipheriv } from 'node:crypto';
import { firebaseScryptHash, verifyFirebaseScrypt } from './verify-scrypt.mjs';

// Synthetic project params (random signer key, Firebase's usual saltSeparator/rounds/memCost shape).
const params = {
  algorithm: 'SCRYPT',
  signerKey: randomBytes(64).toString('base64'),
  saltSeparator: Buffer.from([0x07]).toString('base64'),
  rounds: 8,
  memoryCost: 14,
};

// Independent, inline reimplementation of Firebase's algorithm used to mint the synthetic user's hash.
function mint(password, salt) {
  const key = scryptSync(Buffer.from(password, 'utf8'), Buffer.concat([salt, Buffer.from(params.saltSeparator, 'base64')]), 32,
    { N: 2 ** params.memoryCost, r: params.rounds, p: 1, maxmem: 64 * 1024 * 1024 });
  const c = createCipheriv('aes-256-ctr', key, Buffer.alloc(16));
  return Buffer.concat([c.update(Buffer.from(params.signerKey, 'base64')), c.final()]).toString('base64');
}

const salt = randomBytes(12);
const user = { localId: 'synthetic-1', salt: salt.toString('base64'), passwordHash: mint('correct horse battery staple', salt) };

test('accepts the right password for a synthetic user', async () => {
  assert.equal(await verifyFirebaseScrypt('correct horse battery staple', user, params), true);
});

test('rejects wrong passwords, wrong salt, missing hash', async () => {
  assert.equal(await verifyFirebaseScrypt('correct horse battery stapl', user, params), false);
  assert.equal(await verifyFirebaseScrypt('', user, params), false);
  assert.equal(await verifyFirebaseScrypt('correct horse battery staple', { ...user, salt: randomBytes(12).toString('base64') }, params), false);
  assert.equal(await verifyFirebaseScrypt('correct horse battery staple', { localId: 'google-only' }, params), false);
});

test('rejects when the project signer key differs', async () => {
  const other = { ...params, signerKey: randomBytes(64).toString('base64') };
  assert.equal(await verifyFirebaseScrypt('correct horse battery staple', user, other), false);
});

test('accepts URL-safe base64 and memCost alias', async () => {
  const urlsafe = { ...user, passwordHash: user.passwordHash.replace(/\+/g, '-').replace(/\//g, '_'), salt: user.salt.replace(/\+/g, '-').replace(/\//g, '_') };
  const { memoryCost, ...rest } = params;
  assert.equal(await verifyFirebaseScrypt('correct horse battery staple', urlsafe, { ...rest, memCost: memoryCost }), true);
});

test('throws on incomplete params rather than silently failing open', async () => {
  await assert.rejects(() => verifyFirebaseScrypt('x', user, { rounds: 8 }));
});

// Public example from the firebase/scrypt README (not a real user).
test('matches the published firebase/scrypt example vector', async () => {
  const pub = {
    signerKey: 'jxspr8Ki0RYycVU8zykbdLGjFQ3McFUH0uiiTvC8pVMXAn210wjLNmdZJzxUECKbm0QsEmYUSDzZvpjeJ9WmXA==',
    saltSeparator: 'Bw==', rounds: 8, memoryCost: 14,
  };
  const h = await firebaseScryptHash('user1password', '42xEC+ixf3L2lw==', pub);
  assert.equal(h.toString('base64'), 'lSrfV15cpx95/sZS2W9c9Kp6i/LVgQNDNC/qzrCnh1SAyZvqmZqAjTdn3aoItz+VHjoZilo78198JAdRuid5lQ==');
});

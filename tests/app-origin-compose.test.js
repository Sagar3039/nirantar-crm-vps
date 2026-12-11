/**
 * The API and the worker are told the app's own address (APP_ORIGIN). Without it they fell back to the server's
 * technical name: the website chat refused every visitor, and links and Google / Microsoft sign-in came back wrong.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const compose = readFileSync(new URL('../deploy/vps/docker-compose.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('production services', () => {
  it('get APP_ORIGIN from deploy/.env', () => {
    const shared = /^x-app:[\s\S]*?(?=^\S)/m.exec(compose.replace(/^x-app:/m, 'x-app:'))?.[0] || compose.slice(compose.indexOf('x-app:'), compose.indexOf('\nservices:'));
    assert.match(shared, /\n\s+APP_ORIGIN: \$\{APP_ORIGIN:-\}/);
  });
});

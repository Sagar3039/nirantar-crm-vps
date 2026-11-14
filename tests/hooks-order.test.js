/**
 * Guard against "blank screen" crashes caused by hooks called after an early return / condition.
 * React throws "Rendered more/fewer hooks than during the previous render" and, with no error boundary, the whole app
 * goes white. This happened in SubAccountLayout (useMemo after the access-check early returns), so agency owners got a
 * blank page when opening a sub-account. Only this one rule is checked, so unrelated lint debt cannot fail the test.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

describe('React hooks order', () => {
  it('has no rules-of-hooks violations anywhere in src', async () => {
    const eslint = new ESLint({ overrideConfigFile: fileURLToPath(new URL('../eslint.config.js', import.meta.url)) });
    const results = await eslint.lintFiles(['src/**/*.{js,jsx}']);
    const bad = results.flatMap((r) =>
      r.messages
        .filter((m) => m.ruleId === 'react-hooks/rules-of-hooks')
        .map((m) => `${r.filePath.replace(process.cwd(), '')}:${m.line} ${m.message.split('.')[0]}`)
    );
    assert.deepEqual(bad, []);
  });
});

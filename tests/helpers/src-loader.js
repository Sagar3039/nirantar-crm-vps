/**
 * Lets a Node test import REAL src/ modules that use Vite conventions (the "@/" alias, imports without ".js") and the
 * Firebase web SDK: `firebase/*` resolves to the in-memory fake used by the page tests (tests/integration/firebase-mock.js,
 * its `store` / `log` are the database), `sonner` to the toast recorder, and modules that need a browser or React
 * context are replaced by small stubs. Only plain .js modules can be loaded (no JSX transform).
 *
 *   import { firebase, toasts } from './helpers/src-loader.js';   // must be imported before the modules under test
 *   const ops = await import('../src/lib/pipelineOps.js');
 */
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.join(ROOT, 'src');
const FIREBASE_MOCK = pathToFileURL(path.join(ROOT, 'tests', 'integration', 'firebase-mock.js')).href;
const SONNER_MOCK = pathToFileURL(path.join(ROOT, 'tests', 'integration', 'sonner-mock.js')).href;

const STUBS = {
  '@/lib/firebase': 'export const db = {}; export const auth = { currentUser: null }; export const functions = {}; export const functionsInRegion = () => ({}); export const storage = {}; export default {};',
  '@/lib/AuthContext': 'export const useAuth = () => ({ user: globalThis.__testUser || null }); export const AuthProvider = ({ children }) => children;',
};

/** A file path for an import without extension: x.js, x/index.js (Vite resolves both). */
function withExtension(base) {
  for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^firebase\/(app|auth|firestore|functions|storage)$/.test(specifier)) return { url: FIREBASE_MOCK, shortCircuit: true };
    if (specifier === 'sonner') return { url: SONNER_MOCK, shortCircuit: true };
    if (STUBS[specifier]) return { url: `stub:${specifier}`, shortCircuit: true };
    if (specifier.startsWith('@/')) {
      const file = withExtension(path.join(SRC, specifier.slice(2)));
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:') && !path.extname(specifier)) {
      const parent = fileURLToPath(context.parentURL);
      if (parent.startsWith(SRC)) {
        const file = withExtension(path.resolve(path.dirname(parent), specifier));
        if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('stub:')) return { format: 'module', source: STUBS[url.slice(5)], shortCircuit: true };
    // Vite imports JSON without `with { type: "json" }` (src/lib/callable.js, the Social Planner's networkRules.json).
    // Only for ESM `import` (a CommonJS require() of the same file, e.g. by functions/src code under test, stays JSON).
    if (url.startsWith('file:') && url.endsWith('.json') && !context.importAttributes?.type && context.conditions?.includes('import')) {
      return { format: 'module', source: `export default ${fs.readFileSync(fileURLToPath(url), 'utf8')};`, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

export const firebase = await import(FIREBASE_MOCK);
export const { toasts } = await import(SONNER_MOCK);

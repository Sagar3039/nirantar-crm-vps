/**
 * Build + serve the real app for the browser smoke suite (used only by tests/e2e/run.mjs and Playwright).
 * It is the production build of ../../vite.config.js with three differences:
 *  - emulator mode is on, with the demo project id;
 *  - the emulator ports hard-coded in src/ (9099 / 8080 / 5001) are rewritten to the e2e ports of
 *    firebase.e2e.json, so the suite never talks to emulators someone else is running on the defaults;
 *  - output goes to tests/e2e/.cache/dist, leaving dist/ alone.
 * `vite preview` then serves it the way Firebase Hosting does (see appShellFallback).
 */
import fs from 'node:fs';
import path from 'node:path';
import { mergeConfig } from 'vite';
import baseConfig from '../../vite.config.js';
import { REPO_ROOT, DIST_DIR, PROJECT_ID, HOST, PORTS, DEFAULT_EMULATOR_PORTS as DEFAULTS } from './env.mjs';

// Set here rather than in an .env file: .env.* is git-ignored, so CI would not have it.
process.env.VITE_USE_FIREBASE_EMULATOR = 'true';
process.env.VITE_FIREBASE_PROJECT_ID = PROJECT_ID;

const posix = (p) => p.split(path.sep).join('/');
const SRC_DIR = `${posix(path.join(REPO_ROOT, 'src'))}/`;
const LOOPBACK = '127[.]0[.]0[.]1';

function emulatorPorts() {
  // "http://127.0.0.1:9099" and `http://127.0.0.1:5001/${projectId}/...`
  const urlForm = (from, to) => [new RegExp(`${LOOPBACK}:${from}(?![0-9])`, 'g'), () => `127.0.0.1:${to}`];
  // connectFirestoreEmulator(db, '127.0.0.1', 8080)
  const argForm = (from, to) => [
    new RegExp(`(['"])${LOOPBACK}['"]( *, *)${from}(?![0-9])`, 'g'),
    (_match, quote, comma) => `${quote}127.0.0.1${quote}${comma}${to}`,
  ];
  const rewrites = [
    urlForm(DEFAULTS.auth, PORTS.auth),
    urlForm(DEFAULTS.functions, PORTS.functions),
    argForm(DEFAULTS.firestore, PORTS.firestore),
    argForm(DEFAULTS.functions, PORTS.functions),
  ];
  const leftover = new RegExp(`${LOOPBACK}["'\`]? *[:,] *(?:${Object.values(DEFAULTS).join('|')})(?![0-9])`);
  let rewrittenFiles = 0;
  return {
    name: 'e2e-emulator-ports',
    enforce: 'pre',
    transform(code, id) {
      const file = posix(id.split('?')[0]);
      if (!file.startsWith(SRC_DIR) || !code.includes('127.0.0.1')) return null;
      let out = code;
      for (const [pattern, replacer] of rewrites) out = out.replace(pattern, replacer);
      if (out === code) return null;
      rewrittenFiles += 1;
      return { code: out, map: null };
    },
    // A default port that survives (a new spelling in src/) would silently point the suite at someone else's
    // emulators, so the build fails instead.
    generateBundle(_options, bundle) {
      if (rewrittenFiles === 0) this.error('e2e: no emulator address was rewritten; has src/lib/firebase.js changed how it connects?');
      for (const chunk of Object.values(bundle)) {
        const hit = chunk.type === 'chunk' && leftover.exec(chunk.code);
        if (hit) this.error(`e2e: ${chunk.fileName} still points at a default emulator port (${hit[0]}); extend emulatorPorts() in tests/e2e/vite.config.js`);
      }
    },
  };
}

/**
 * firebase.json sends every URL that is not a file to /app.html (the SPA shell); index.html is the prerendered
 * marketing home page. `vite preview` would fall back to index.html, so do what Hosting does: a path that is a
 * prerendered page (cleanUrls: /login -> login.html) is left alone, any other extension-less path gets the shell.
 */
function appShellFallback() {
  return {
    name: 'e2e-app-shell-fallback',
    configurePreviewServer(server) {
      server.middlewares.use((req, _res, next) => {
        const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        const looksLikeFile = path.extname(pathname) !== '';
        const prerendered = pathname === '/' || fs.existsSync(path.join(DIST_DIR, `${pathname}.html`));
        if (!looksLikeFile && !prerendered) req.url = '/app.html';
        next();
      });
    },
  };
}

export default (env) => mergeConfig(baseConfig(env), {
  plugins: [emulatorPorts(), appShellFallback()],
  build: { outDir: DIST_DIR, emptyOutDir: true, reportCompressedSize: false },
  preview: { host: HOST, port: PORTS.app, strictPort: true },
});

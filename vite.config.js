import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, defaultServerConditions } from 'vite'
import path from 'path'
import { execSync } from 'child_process'
import seoPlugin from './vite-plugin-seo.js'
import pwaPlugin from './vite-plugin-pwa.js'

// Sent with browser error reports (src/lib/errorReporting.js) so an error can be tied to a deploy:
// build time plus commit, e.g. "20261119-1432-695366c". VITE_BUILD_ID overrides it (letters, digits, . _ - only).
function buildId() {
  if (process.env.VITE_BUILD_ID) return process.env.VITE_BUILD_ID;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
  try {
    return `${stamp}-${execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()}`;
  } catch {
    return stamp;
  }
}

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // Vite copies every VITE_ value into the bundle wherever code reads import.meta.env as a whole, and anyone holding
  // an App Check debug token can mint valid App Check tokens. It belongs in .env.development.local only.
  if (command === 'build' && env.VITE_APPCHECK_DEBUG_TOKEN) {
    throw new Error('VITE_APPCHECK_DEBUG_TOKEN is set for a build: it would be published in the bundle. Keep it in .env.development.local (npm run dev only).');
  }
  return {
    define: {
      __APP_BUILD_ID__: JSON.stringify(buildId()),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    // react-router-dom 7 gives Node its ES module only under the "module-sync" condition (its CommonJS file re-exports
    // react-router, so named imports fail): server-side loads (page tests, prerender) must ask for it.
    ssr: { resolve: { externalConditions: ['module-sync'], conditions: ['module-sync', ...defaultServerConditions] } },
    // The /api/resend and /api/twilio dev-server proxies that used to live
    // here are gone. They only ever forwarded to Resend/Twilio in local
    // `vite dev` - they did nothing in a production build - and existed
    // only to support the client code that called those APIs directly
    // with exposed secrets. All Resend/Twilio calls now go through
    // Cloud Functions (see /functions), so no proxy is needed in dev or
    // prod.
    plugins: [
      react(),
      // Prerendered marketing pages, the app.html shell, head tags and font preload (see vite-plugin-seo.js).
      seoPlugin({ appHosts: env.VITE_APP_HOSTS || '' }),
      // Installable app: manifest, service worker, offline page (see vite-plugin-pwa.js).
      pwaPlugin(),
    ],
    build: {
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          // Only group what every page needs (React + core Firebase). Everything else - charts, lodash,
          // date-fns, editors, resizable panels - is left to Rollup so it lands in the
          // chunk of the page that uses it and is never downloaded up front.
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            const n = id.replace(/\\/g, '/');
            if (/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom|@remix-run\/router)\//.test(n)) return 'vendor-react';
            if (/node_modules\/(@firebase|firebase|re2js|idb)\//.test(n)) return 'vendor-firebase';
            return undefined;
          },
        },
      },
    },
  };
});

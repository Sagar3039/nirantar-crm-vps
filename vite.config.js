import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import path from 'path'
import seoPlugin from './vite-plugin-seo.js'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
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
    ],
    build: {
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        output: {
          // Only group what every page needs (React + core Firebase). Everything else - charts, lodash,
          // date-fns, editors, resizable panels, Firebase Storage - is left to Rollup so it lands in the
          // chunk of the page that uses it and is never downloaded up front.
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            const n = id.replace(/\\/g, '/');
            if (/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom|@remix-run\/router)\//.test(n)) return 'vendor-react';
            if (/node_modules\/(@firebase\/storage|firebase\/storage)\//.test(n)) return undefined;
            if (/node_modules\/(@firebase|firebase|re2js|idb)\//.test(n)) return 'vendor-firebase';
            return undefined;
          },
        },
      },
    },
  };
});

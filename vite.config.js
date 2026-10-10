import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import path from 'path'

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
    ]
  };
});

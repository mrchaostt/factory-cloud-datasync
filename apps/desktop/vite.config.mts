import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

/**
 * 生产构建收紧 CSP；开发模式 Vite/React Refresh 需要内联 preamble，
 * 仅开发服务器放行 inline script（打包产物本身没有内联脚本）。
 */
function cspMeta(): Plugin {
  return {
    name: 'factory-csp-meta',
    transformIndexHtml(html, context) {
      const isDevServer = Boolean(context.server);
      const policy = [
        "default-src 'self'",
        isDevServer ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self' data:",
        'connect-src http: https:',
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'"
      ].join('; ');
      return html.replace('__CSP__', policy);
    }
  };
}

export default defineConfig({
  plugins: [react(), cspMeta()],
  // Electron 以 file:// 加载生产构建，必须用相对资源路径
  base: './',
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    sourcemap: false
  },
  server: {
    port: 5173,
    strictPort: true
  }
});
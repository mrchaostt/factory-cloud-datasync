/// <reference types="vite/client" />

import type { DesktopBridge } from '../electron/bridge';

declare global {
  interface Window {
    /** preload 注入；浏览器预览 / 单元测试下不存在，走内存降级实现 */
    desktopBridge?: DesktopBridge;
  }
}

export {};
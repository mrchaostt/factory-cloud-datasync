import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// globals 关闭时 RTL 不会自动注册清理
afterEach(() => {
  cleanup();
});
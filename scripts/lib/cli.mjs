import { pathToFileURL } from 'node:url';

/** 仅当文件被 `node xxx.mjs` 直接执行时运行 main，被测试 import 时保持安静 */
export function runCli(importMetaUrl, name, main) {
  const entry = process.argv[1];
  if (!entry || importMetaUrl !== pathToFileURL(entry).href) {
    return;
  }
  main().catch((error) => {
    console.error(`[${name}] 失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
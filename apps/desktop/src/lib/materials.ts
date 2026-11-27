import type { Material } from '@factory-cloud-datasnyc/shared';

/**
 * 服务端只做子串匹配并按名称排序；桌面端按「精确 → 前缀 → 包含」再排一次，
 * 保证候选下拉与键盘选择先命中名称完全一致的物料。
 */
export function sortMaterialsByRelevance(items: Material[], keyword: string): Material[] {
  const key = keyword.trim().toLowerCase();
  if (!key) {
    return items;
  }
  const rank = (name: string): number => {
    const lowered = name.trim().toLowerCase();
    if (lowered === key) return 0;
    if (lowered.startsWith(key)) return 1;
    return lowered.includes(key) ? 2 : 3;
  };
  return [...items].sort((left, right) => {
    const byRank = rank(left.name) - rank(right.name);
    if (byRank !== 0) return byRank;
    const byLength = left.name.length - right.name.length;
    if (byLength !== 0) return byLength;
    return left.name.localeCompare(right.name, 'zh-Hans-CN');
  });
}
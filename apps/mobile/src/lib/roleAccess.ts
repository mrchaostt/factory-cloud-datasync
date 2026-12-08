/** 手机端仅开放给老板与管理员；服务端按 X-Client-Type: mobile 做第一道拦截。 */
export const MOBILE_ROLE_DENIED_TITLE = '仅限老板或管理员账号';

export const MOBILE_ROLE_DENIED_MESSAGE =
  '手机端仅限老板或管理员账号（boss / admin）登录。';

/**
 * 手机端允许登录的角色：boss（老板）与 admin（管理员）。
 *
 * 保留 `isAdminRole` 名称以兼容既有调用方，语义已扩展为「管理角色」。
 */
export function isAdminRole(role: string): boolean {
  return role === 'boss' || role === 'admin';
}

/** 语义化别名：手机端可登录角色 = 管理角色 */
export const isMobileAllowedRole = isAdminRole;

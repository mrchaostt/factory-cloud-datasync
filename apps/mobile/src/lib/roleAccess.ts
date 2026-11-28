/** 手机端仅开放给老板账号；服务端按 X-Client-Type: mobile 做第一道拦截。 */
export const MOBILE_ROLE_DENIED_TITLE = '仅限老板账号';

export const MOBILE_ROLE_DENIED_MESSAGE = '手机端仅限老板账号（viewer）登录。';

export function isViewerRole(role: string): boolean {
  return role === 'viewer';
}

import { loginShapedUserinfoUser } from './git-context.ts';

export function redactShareSubprocessStderr(stderr: string): string {
  return stderr.replace(/(https?:\/\/)([^\s/]*)@/g, (whole, scheme: string, userinfo: string) => {
    const colon = userinfo.indexOf(':');
    const user = colon === -1 ? userinfo : userinfo.slice(0, colon);
    const keepUser = user !== '' && loginShapedUserinfoUser(user) !== undefined;
    if (colon === -1) return keepUser ? whole : `${scheme}***@`;
    return `${scheme}${keepUser ? user : '***'}:***@`;
  });
}

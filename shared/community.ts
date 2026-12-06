export const communityRulesVersion = '1';
export const communityRulesHeader = 'x-ustatap-community-rules';

export function isCommunitySubmission(method: string, path: string): boolean {
  if (method === 'POST') {
    return path === '/me/projects'
      || path === '/jobs'
      || /^\/projects\/[a-zA-Z0-9_-]+\/reviews$/.test(path)
      || /^\/chat\/[a-zA-Z0-9_-]+$/.test(path);
  }

  if (method === 'PUT') {
    return path === '/me/professional' || path === '/me/avatar' || /^\/me\/projects\/[a-zA-Z0-9_-]+$/.test(path)
      || /^\/jobs\/[a-zA-Z0-9_-]+\/quote$/.test(path);
  }

  return false;
}

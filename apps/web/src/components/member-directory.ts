import type { Person } from './PersonPicker';

export async function searchMemberDirectory(userName: string, signal: AbortSignal): Promise<Person[]> {
  const response = await fetch('/api/hik/uedro/userList', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ userName, pageNo: 1, pageSize: 30 }),
  });
  const body = await response.json();
  if (!response.ok || body?.ok === false || !Array.isArray(body?.data?.list)) throw new Error();
  return body.data.list;
}

export function memberDepartment(path?: string) {
  const parts = typeof path === 'string' ? path.split(/[\\/]/).map(part => part.trim()).filter(Boolean) : [];
  return { short: parts.slice(-2).join(' / '), full: parts.join(' / ') };
}

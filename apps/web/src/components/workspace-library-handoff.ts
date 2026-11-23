import type { ChatAttachment } from '@open-design/contracts';
import { getStoredUsername } from '../auth/auth';

function key(draftKey: string) { return `od:library-handoff:${JSON.stringify([getStoredUsername(), draftKey])}`; }
function read(storageKey: string): ChatAttachment[] {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
    return Array.isArray(value) ? value.filter(item => item && typeof item.path === 'string' && typeof item.name === 'string' && ['file', 'image'].includes(item.kind)) : [];
  } catch { return []; }
}
export function queueLibraryAttachments(projectId: string, conversationId: string, attachments: ChatAttachment[]) {
  const storageKey = key(`od:chat-composer:draft:${projectId}:${conversationId}`);
  const previous = read(storageKey);
  const byPath = new Map([...previous, ...attachments].map(item => [item.path, item]));
  sessionStorage.setItem(storageKey, JSON.stringify([...byPath.values()]));
}
export function readLibraryAttachments(draftKey?: string): ChatAttachment[] {
  return draftKey ? read(key(draftKey)) : [];
}
export function takeLibraryAttachments(draftKey?: string): ChatAttachment[] {
  if (!draftKey) return [];
  const storageKey = key(draftKey);
  const attachments = read(storageKey);
  sessionStorage.removeItem(storageKey);
  return attachments;
}

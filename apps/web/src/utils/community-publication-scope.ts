export interface PublicationDepartment {
  id: string;
  name: string;
}

export type PublicationScope = 'public' | `department:${string}`;

/** Login metadata supplies the department; this is a UI grouping key, not authorization. */
export function publicationDepartmentFromUserInfo(value: unknown): PublicationDepartment | null {
  if (!value || typeof value !== 'object') return null;
  const user = value as Record<string, unknown>;
  const path = typeof user.departmentPath === 'string' ? user.departmentPath
    : typeof user.departmentDetail === 'string' ? user.departmentDetail : '';
  const parts = path.split(/[\\/]/).map((part) => part.trim()).filter(Boolean);
  const department = typeof user.department === 'string' ? user.department.trim() : '';
  const name = parts[1] || department;
  if (!name) return null;
  const code = department === name && typeof user.departmentCode === 'string' ? user.departmentCode.trim() : '';
  return { id: code || parts.slice(0, 2).join('/') || name, name };
}

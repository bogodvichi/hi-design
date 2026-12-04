import type { SkillSummary } from '../types';

export function skillMatchesQuery(
  skill: SkillSummary,
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [skill.id, skill.name, skill.slug ?? '', skill.description, skill.mode, skill.surface ?? '', ...skill.triggers]
    .join(' ')
    .toLowerCase()
    .includes(q);
}

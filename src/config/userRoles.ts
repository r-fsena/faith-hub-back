/** Canonical access profiles. Order is used for delegation, never for route inheritance. */
export const CANONICAL_ROLES = ['MEMBER', 'VOLUNTEER', 'LEADER', 'TREASURER', 'ADMIN', 'PASTOR', 'SUPERADMIN'] as const;
export type CanonicalRole = typeof CANONICAL_ROLES[number];
export const ROLE_LABELS: Record<CanonicalRole, string> = {
  MEMBER: 'Membro', VOLUNTEER: 'Voluntário', LEADER: 'Líder de pequeno grupo',
  TREASURER: 'Tesoureiro', ADMIN: 'Administrador da igreja', PASTOR: 'Pastor',
  SUPERADMIN: 'Administrador da plataforma'
};
const ROLE_ALIASES: Record<string, CanonicalRole> = {
  MEMBRO: 'MEMBER', VISITANTE: 'MEMBER', VOLUNTARIO: 'VOLUNTEER',
  LIDER: 'LEADER', 'LIDER DE CELULA': 'LEADER',
  'PASTOR DE UNIDADE': 'PASTOR', 'PASTOR REGIONAL': 'PASTOR',
  TESOUREIRO: 'TREASURER', TESOURARIA: 'TREASURER', ADMINISTRADOR: 'ADMIN',
  SUPER_ADMIN: 'SUPERADMIN', MASTER_ADMIN: 'SUPERADMIN', MASTER: 'SUPERADMIN', ADMIN_MASTER: 'SUPERADMIN'
};
export function normalizeRole(value?: string | null): string {
  const role = String(value || 'MEMBER').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim().replace(/\s+/g, ' ');
  return ROLE_ALIASES[role] || role;
}
export function isCanonicalRole(value: string): value is CanonicalRole {
  return (CANONICAL_ROLES as readonly string[]).includes(value);
}
export function getRoleLabel(value?: string | null): string {
  const role = normalizeRole(value);
  return isCanonicalRole(role) ? ROLE_LABELS[role] : String(value || 'Perfil não reconhecido');
}
/** Delegation does not change the explicit allowed-role lists on protected routes. */
export function canAssignRole(actor: string, target: string): boolean {
  const actorRole = normalizeRole(actor), targetRole = normalizeRole(target);
  if (!isCanonicalRole(actorRole) || !isCanonicalRole(targetRole)) return false;
  if (targetRole === 'SUPERADMIN') return actorRole === 'SUPERADMIN';
  return CANONICAL_ROLES.indexOf(targetRole) <= CANONICAL_ROLES.indexOf(actorRole);
}

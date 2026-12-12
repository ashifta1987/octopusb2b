/** The mother application has one workspace. Departments remain dashboard modules. */
export const WORKSPACES = [
  { key: 'admin', label: 'Admin', description: 'Administration and operations', href: '/office' },
] as const;

export function workspacesFor(session: { isAdmin: boolean } | null | undefined) {
  return session?.isAdmin ? [...WORKSPACES] : [];
}

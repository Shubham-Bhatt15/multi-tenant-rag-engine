export const ROLE_RANK = { viewer: 1, editor: 2, admin: 3 } as const;
export type Role = keyof typeof ROLE_RANK;
export const hasRole = (user: Role, min: Role) => ROLE_RANK[user] >= ROLE_RANK[min];
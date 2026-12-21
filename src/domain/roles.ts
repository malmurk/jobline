export const ROLES = ["owner", "office", "crew"] as const;
export type Role = (typeof ROLES)[number];

export const seesMoney = (role: Role): boolean => role !== "crew";
export const seesAllJobs = (role: Role): boolean => role !== "crew";

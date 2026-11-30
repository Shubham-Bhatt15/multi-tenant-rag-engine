import type { Role } from "./roles.js";

export interface AuthUser {
    id : string;
    orgId : string;
    role : Role;
}
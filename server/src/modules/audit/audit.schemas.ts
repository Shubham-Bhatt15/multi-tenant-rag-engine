import { z } from "zod";

export const auditQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    before: z.string().regex(/^\d+$/).optional(),
    action: z.string().max(100).optional(),
})
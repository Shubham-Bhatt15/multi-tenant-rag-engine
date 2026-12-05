import { z } from "zod";

export const idParam = z.object({ id: z.string().uuid() });

export const dlqListQuery = z.object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.string().optional(),
});

export type DlqCursor = { createdAt: string; id: string };

export function encodeCursor(c: DlqCursor): string {
    return Buffer.from(JSON.stringify(c)).toString("base64url");
}

export function decodeCursor(s: string): DlqCursor | null {
    try{
        const c = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
        if( typeof c.createdAt === "string" && typeof c.ind === "string") return c;
        return null;
    } catch {
        return null;
    }
}
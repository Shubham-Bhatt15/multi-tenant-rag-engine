import { z } from "zod";
import type { Role } from "../search/search.service.js";
import { hasRole } from "../../lib/roles.js";


export const TOOLS = {
  search_documents: {
    minRole: "viewer",
    needsApproval: false,
    args: z.object({ query: z.string().trim().min(1).max(500) }).strict(),
  },
  delete_document: {
    minRole: "editor",
    needsApproval: true,
    args: z.object({ documentId: z.string().uuid() }).strict(),
  },
} as const;

export type ToolName = keyof typeof TOOLS;

export type Decision =
  | { ok: false; reason: "unknown_tool" | "forbidden" | "bad_arguments" }
  | { ok: true; tool: ToolName; args: Record<string, string>; needsApproval: boolean };

// The model only proposes. This function decides, using the caller's real role.
export function checkToolCall(role: Role, name: string, args: unknown): Decision {
  if (!Object.hasOwn(TOOLS, name)) return { ok: false, reason: "unknown_tool" };
  const tool = TOOLS[name as ToolName];
  if (!hasRole(role, tool.minRole)) return { ok: false, reason: "forbidden" };
  const parsed = tool.args.safeParse(args);
  if (!parsed.success) return { ok: false, reason: "bad_arguments" };
  return { ok: true, tool: name as ToolName, args: parsed.data, needsApproval: tool.needsApproval };
}
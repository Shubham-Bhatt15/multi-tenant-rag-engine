import { describe, it, expect } from "vitest";
import { checkToolCall } from "./tools.js";

const id = "3b288cf9-aef4-49d9-8721-c034711507d1";

describe("checkToolCall", () => {
  it("rejects a tool that does not exist", () => {
    expect(checkToolCall("admin", "toString", {})).toEqual({ ok: false, reason: "unknown_tool" });
  });

  it("stops a viewer from requesting a delete", () => {
    expect(checkToolCall("viewer", "delete_document", { documentId: id }))
      .toEqual({ ok: false, reason: "forbidden" });
  });

  it("rejects bad or extra arguments", () => {
    for (const args of [{ documentId: "x" }, { documentId: id, orgId: id }, null]) {
      expect(checkToolCall("admin", "delete_document", args))
        .toEqual({ ok: false, reason: "bad_arguments" });
    }
  });

  it("marks delete as needing approval, but not search", () => {
    expect(checkToolCall("editor", "delete_document", { documentId: id }))
      .toMatchObject({ ok: true, needsApproval: true });
    expect(checkToolCall("viewer", "search_documents", { query: "leave" }))
      .toMatchObject({ ok: true, needsApproval: false });
  });
});
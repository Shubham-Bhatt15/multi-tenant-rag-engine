import { describe, it, expect } from "vitest";
import { rerank, type ScoreFn } from "./reranker.js";

const hits = [{ content: "low" }, { content: "high" }, { content: "mid" }];
const byLabel: ScoreFn = async (_q, passages) =>
  passages.map((p) => ({ low: 1, mid: 2, high: 3 })[p as "low" | "mid" | "high"]);

describe("rerank", () => {
  it("orders by score and keeps the top K", async () => {
    const out = await rerank("q", hits, 2, byLabel);
    expect(out.map((h) => h.content)).toEqual(["high", "mid"]);
  });

  it("does not call the scorer for an empty list", async () => {
    const boom: ScoreFn = async () => { throw new Error("should not run"); };
    expect(await rerank("q", [], 5, boom)).toEqual([]);
  });

  it("rejects a wrong number of scores", async () => {
    await expect(rerank("q", hits, 2, async () => [1])).rejects.toThrow(/wrong number/);
  });
  
  
});
import { describe, it, expect } from "vitest";
import { applyConfidence } from "./reranker.js";

describe("applyConfidence", () => {
  it("keeps the results when the best score reaches the cut-off", () => {
    const hits = [{ rerank_score: -1.3 }, { rerank_score: -11 }];
      expect(applyConfidence(hits, -6)).toEqual([hits[0]]);
  });

  it("returns nothing when even the best score is too low", () => {
    expect(applyConfidence([{ rerank_score: -9.96 }], -6)).toEqual([]);
  });
});

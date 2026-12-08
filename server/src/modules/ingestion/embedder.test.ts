import { describe, it, expect, beforeAll } from "vitest";

let embedBatch: (texts: string[]) => Promise<number[][]>;
let EMBED_DIM: number;

beforeAll(async () => {
  process.env.EMBEDDER = "fake"; // must be set before env.ts is first imported
  const m = await import("./embedder.js");
  embedBatch = m.embedBatch;
  EMBED_DIM = m.EMBED_DIM;
});

describe("fake embedder", () => {
  it("gives different vectors for different texts", async () => {
    const [a, b] = await embedBatch(["alpha", "bravo"]);
    expect(a).not.toEqual(b);
  });

  it("is deterministic for the same text", async () => {
    const [a] = await embedBatch(["alpha"]);
    const [b] = await embedBatch(["alpha"]);
    expect(a).toEqual(b);
  });

  it("returns 384-dim unit vectors", async () => {
    const [v] = await embedBatch(["alpha"]);
    expect(v).toHaveLength(EMBED_DIM);
    const norm = Math.sqrt(v!.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 5);
  });
});
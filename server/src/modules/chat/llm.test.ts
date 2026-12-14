import { describe, it, expect } from "vitest";
import { parseSse } from "./llm.js";

const event = (text: string) =>
  `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\r\n\r\n`;

async function collect(pieces: string[]): Promise<string> {
  async function* source() { yield* pieces; }
  let out = "";
  for await (const t of parseSse(source())) out += t;
  return out;
}

describe("parseSse", () => {
  it("joins the text of several events", async () => {
    expect(await collect([event("Hello "), event("world")])).toBe("Hello world");
  });

  it("handles an event split across two network chunks", async () => {
    const e = event("split");
    expect(await collect([e.slice(0, 20), e.slice(20)])).toBe("split");
  });
});
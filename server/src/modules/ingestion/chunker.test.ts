import { describe, it, expect } from "vitest";
import { chunkText } from "./chunker.js";

describe("chunkText",()=>{
    it("returns [] for empty or whitespaces input",()=>{
        expect(chunkText("")).toEqual([]);    // if chunktesxt empty expect empty array.
        expect(chunkText("   \n\n   ")).toEqual([]);   // if chunktext spaces and endline only.
    });

    it("never produces a chunk longer than size",() => {
        const text = "word ".repeat(1000);
        const chunks = chunkText(text, 200, 20);
        expect(chunks.length).toBeGreaterThan(1);
        for(const c of chunks) expect(c.length).toBeLessThanOrEqual(200);
    });

    it("is deterministic",() => {
        const text = "Sentence one. Sentence two. ".repeat(100);
        expect(chunkText(text,200,20)).toEqual(chunkText(text, 200, 20));
    });

    it("returns a single chunk for short text",()=>{
        expect(chunkText("Hello world.")).toEqual(["Hello world."]);
    });

    it("overlaps consecutive chunks", () => {
        const text = Array.from({ length: 200}, (_, i) => `w${i}`).join(" ");
        const chunks = chunkText(text, 200, 40);
        expect(chunks.length).toBeGreaterThan(2);
        for(let i = 1;i < chunks.length;i++){
            const tail = chunks[i-1]!.slice(-20);
            expect(chunks[i]!.includes(tail.trim().split(" ").pop()!)).toBe(true);
        }
    })

    it("throws when overlap >= size", () => {
        expect(() => chunkText("abc", 100, 100)).toThrow();
    });

    it("keeps all content", () => {
        const words = Array.from({ length: 300 }, (_, i) => `w${i}`);
        const joined = chunkText(words.join(" "), 200, 40).join(" ");
        for (const w of words) expect(joined).toContain(w);
    });
})
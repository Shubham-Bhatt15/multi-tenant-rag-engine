import { env } from "../../config/env.js";

export type StreamFn = (system: string, user: string) => AsyncIterable<string>;

// Turns Gemini's server-sent events into text pieces.
export async function* parseSse(chunks: AsyncIterable<string>): AsyncGenerator<string> {
  let buffer = "";
  for await (const chunk of chunks) {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? ""; // keep the unfinished line for next time
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = JSON.parse(line.slice(5).trim());
      for (const part of data.candidates?.[0]?.content?.parts ?? []) {
            if (typeof part.text === "string" && part.text && !part.thought) yield part.text;
      }
    }
  }
}

async function* decode(body: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  for await (const bytes of body) yield decoder.decode(bytes, { stream: true });
}

async function* geminiStream(system: string, user: string): AsyncGenerator<string> {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not set");
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${env.LLM_MODEL}:streamGenerateContent?alt=sse`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
      }),
      signal: AbortSignal.timeout(30_000),
    }
  );
  if (!res.ok || !res.body) throw new Error(`Gemini request failed with status ${res.status}`);
  yield* parseSse(decode(res.body));
}

async function* fakeStream(): AsyncGenerator<string> {
  yield "This is a fake answer ";
  yield "[1].";
}

export const streamAnswer: StreamFn = (system, user) =>
  env.LLM_PROVIDER === "fake" ? fakeStream() : geminiStream(system, user);
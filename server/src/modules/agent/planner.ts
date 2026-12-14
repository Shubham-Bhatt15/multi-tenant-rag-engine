import { env } from "../../config/env.js";

export interface Proposal { name: string; args: unknown }

const str = { type: "STRING" };
const DECLARATIONS = [
  { name: "search_documents", description: "Search the company documents.",
    parameters: { type: "OBJECT", properties: { query: str }, required: ["query"] } },
  { name: "delete_document", description: "Request deletion of a document by its ID.",
    parameters: { type: "OBJECT", properties: { documentId: str }, required: ["documentId"] } },
];

function fakePlan(message: string): Proposal {
  const id = /^delete ([0-9a-f-]{36})$/i.exec(message)?.[1];
  return id
    ? { name: "delete_document", args: { documentId: id } }
    : { name: "search_documents", args: { query: message } };
}

async function geminiPlan(message: string): Promise<Proposal | null> {
  if (!env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not set");
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${env.LLM_MODEL}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: message }] }],
        tools: [{ functionDeclarations: DECLARATIONS }],
      }),
      signal: AbortSignal.timeout(30_000),
    }
  );
  if (!res.ok) throw new Error(`Gemini request failed with status ${res.status}`);
  const data: any = await res.json();
  const call = data.candidates?.[0]?.content?.parts?.find((p: any) => p.functionCall)?.functionCall;
  return call ? { name: call.name, args: call.args } : null;
}

export const proposeToolCall = async (message: string): Promise<Proposal | null> =>
  env.LLM_PROVIDER === "fake" ? fakePlan(message) : geminiPlan(message);
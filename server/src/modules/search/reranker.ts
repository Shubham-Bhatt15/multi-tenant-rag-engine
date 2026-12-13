import { env } from "../../config/env.js";

export type ScoreFn = (query: string, passages: string[]) => Promise<number[]>

async function fakeScore(query: string, passages: string[]): Promise<number[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return passages.map((p) => {
        const text = p.toLowerCase();
        return words.filter((w) => text.includes(w)).length / Math.max(words.length,1);
    });
}

let loaded: Promise<{ tokenizer: any; model: any}> | null =null;

function getModel() {
    loaded ??= import("@huggingface/transformers")
        .then(async (t) => ({
            tokenizer: await t.AutoTokenizer.from_pretrained(env.RERANK_MODEL),
            model: await t.AutoModelForSequenceClassification.from_pretrained(env.RERANK_MODEL),
        }))
        .catch((e)=>{
            loaded = null;
            throw e;
        });
        return loaded;
}

async function localScore(query: string,passages: string[]): Promise<number[]> {
    const { tokenizer, model } = await getModel();
    const scores: number[] = [];
    for (let i = 0;i < passages.length; i += 16){
        const batch = passages.slice(i,i+16);

        const inputs = tokenizer(new Array(batch.length).fill(query), {
            text_pair: batch,
            padding: true,
            truncation: true,

        });
        const { logits } = await model(inputs);
        scores.push(...(logits.tolist() as number[][]).map((row) => row[0]!));
    }
    return scores;
}

export const scorePairs: ScoreFn = (query,passages) =>
    env.RERANKER == "fake" ? fakeScore(query,passages) : localScore(query,passages);

export async function rerank<T extends{ content: string}>(
    query: string,
    hits: T[],
    topK: number,
    score: ScoreFn = scorePairs
): Promise <(T & {rerank_score:number })[]>{
    if(hits.length===0) return [];
    const scores = await score(query, hits.map((h)=> h.content));
    if (scores.length !== hits.length) throw new Error("Reranker returned the wrong number of scores");
    return hits
        .map((h,i) => ({...h,rerank_score: scores[i]! }))
        .sort((a,b) => b.rerank_score - a.rerank_score)
        .slice(0,topK);
}
// Provisional cut-off for the local model's raw scores; tune with the Phase 5 eval set.
export const MIN_SCORE = -6;

// Expects hits sorted best-first, as rerank() returns them.
export function applyConfidence<T extends { rerank_score: number }>(hits: T[], minScore = MIN_SCORE): T[] {
  const best = hits[0];
  return best && best.rerank_score >= minScore ? hits : [];
}

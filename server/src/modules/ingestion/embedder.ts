import { createHash } from "node:crypto";
import { env } from "../../config/env.js";

export const EMBED_DIM = 384;

export type EmbedFn = (texts : string[]) => Promise<number[][]>;

function fakeVector(text: string): number[]{
    const v: number[] = [];
    for(let block =0;v.length < EMBED_DIM;block++){
        for(const byte of createHash("sha256").update(`${block}:${text}`).digest()){
            if(v.length<EMBED_DIM) v.push(byte/ 127.5-1);
        }
    }
    const norm  = Math.sqrt(v.reduce((s,x) => s + x*x,0));
    return v.map((x)=> x/norm);
}

let extractor: Promise<any> | null = null;
function getExtractor() {
    extractor ??= import("@huggingface/transformers")
        .then((m)=> m.pipeline("feature-extraction",env.EMBED_MODEL))
        .catch((e)=>{ extractor = null ; throw e;})
        return extractor;
}

async function localEmbed( texts : string[]) : Promise<number[][]> {
    const ex = await getExtractor();
    const out : number[][] = [];
    for (let i=0;i<texts.length; i+= 16){
        const t = await ex(texts.slice(i,i+16),{ pooling: "mean", normalize: true});
        out.push(...(t.tolist() as number[][]));
    }
    return out;
}

export const embedBatch: EmbedFn = (texts) =>
    env.EMBEDDER == "fake" ? Promise. resolve(texts.map(fakeVector)): localEmbed(texts);

export const embeddingModelName = () => (env.EMBEDDER === "fake"?"fake-384": env.EMBED_MODEL);

export const toPgVector = (v: number[]) => `[${v.join(",")}]`;
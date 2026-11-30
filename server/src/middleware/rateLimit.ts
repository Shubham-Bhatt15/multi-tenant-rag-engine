import type { Request,Response,NextFunction } from "express";
import { Redis } from "ioredis";
import { env } from "../config/env.js" ;
import { tooManyRequests } from "../lib/errors.js";

const rlRedis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, commandTimeout:500 });
rlRedis.on("error", (e) => console.error("[rate-limit redis]",e.message));

export interface RateLimitOptions {
    name: string;
    limit: number;
    windowSec: number;
    key?: (req:Request) => string;
}

export function rateLimit( opts: RateLimitOptions){
    const keyFn = opts.key ?? ((req) => req.user?.id ?? "unknown");

    return async (req: Request, res: Response, next: NextFunction) => {
        const nowSec = Math.floor( Date.now() / 1000);
        const windowId = Math.floor(nowSec / opts.windowSec);
        const key = `rl:${opts.name}:${keyFn(req)}:${windowId}` ;

        let count: number;
        try{
            
            const results = await rlRedis.multi().incr(key).expire(key, opts.windowSec).exec();
            count = Number(results?.[0]?.[1]);
            if(!Number.isFinite(count)) throw new Error("unexpected Redis reply");
        } catch(err){
            console.error("rate limited unavailable, failing open:",err);
            return next();
        }
        res.setHeader("X-RateLimit-Limit", opts.limit);
        res.setHeader("X-RateLimit-Remaining",Math.max(0,opts.limit -count));

        if(count > opts.limit) {
            res.setHeader("Retry-After", opts.windowSec-(nowSec % opts.windowSec));
            return next(tooManyRequests());
        }
        next();
    };
}
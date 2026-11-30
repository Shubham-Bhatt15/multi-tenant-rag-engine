export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}
export const unauthorized = (m = "Unauthorized") => new HttpError(401, m, "UNAUTHORIZED");
export const forbidden = (m = "Forbidden") => new HttpError(403, m, "FORBIDDEN");
export const conflict = (m: string) => new HttpError(409, m, "CONFLICT");

export const notFound = (m = "Not found") => new HttpError(404, m, "NOT_FOUND");
export const unsupportedMedia = (m: string) => new HttpError(415, m, "UNSUPPORTED_MEDIA");
export const unprocessable = (m:string) => new HttpError(422,m,"IDEMPOTENCY_KEY_REUSED");
export const tooManyRequests = (m ="Too many requests") => new HttpError(429,m,"RATE_LIMITED");
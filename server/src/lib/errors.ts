export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}
export const unauthorized = (m = "Unauthorized") => new HttpError(401, m, "UNAUTHORIZED");
export const forbidden = (m = "Forbidden") => new HttpError(403, m, "FORBIDDEN");
export const conflict = (m: string) => new HttpError(409, m, "CONFLICT");
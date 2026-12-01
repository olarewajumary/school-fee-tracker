import type { RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import { tooManyRequests } from "../errors/app-error";

export type LimiterOptions = {
  windowMs: number;
  limit: number;
  // When true, requests that succeed (status below 400) are not counted.
  skipSuccessfulRequests?: boolean;
};

export function createRateLimiter(options: LimiterOptions): RequestHandler {
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    skipSuccessfulRequests: options.skipSuccessfulRequests ?? false,
    // Sends Retry-After on a 429 plus the standard RateLimit headers; drops the old X-RateLimit-*.
    standardHeaders: "draft-7",
    legacyHeaders: false,
    // Hand the refusal to our central error handler, so it has the same shape as every error.
    handler: (_req, _res, next) => {
      next(tooManyRequests());
    },
  });
}

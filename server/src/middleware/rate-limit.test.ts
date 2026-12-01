import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { errorHandler } from "./error-handler";
import { createRateLimiter } from "./rate-limit";
import type { LimiterOptions } from "./rate-limit";
import { requestLogger } from "./request-logger";

// A fresh app (and so a fresh limiter with fresh counters) for every test.
function buildTestApp(options: LimiterOptions, trustProxy = false) {
  const app = express();

  if (trustProxy) app.set("trust proxy", 1);

  app.use(requestLogger);

  const limiter = createRateLimiter(options);

  app.get("/ping", limiter, (_req, res) => {
    res.json({ ok: true });
  });

  // Fails with 401 when ?fail=1 is present, so tests can mix failures and successes.
  app.get("/maybe", limiter, (req, res) => {
    if (req.query.fail) {
      res.status(401).json({ ok: false });
      return;
    }
    res.json({ ok: true });
  });

  app.use(errorHandler);

  return app;
}

const LIMIT_OF_TWO: LimiterOptions = { windowMs: 60_000, limit: 2 };

describe("createRateLimiter", () => {
  it("allows requests up to the limit, then answers 429 (positive control first)", async () => {
    const app = buildTestApp(LIMIT_OF_TWO);

    const first = await request(app).get("/ping");
    const second = await request(app).get("/ping");
    const third = await request(app).get("/ping");

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(429);
  });

  it("answers in the standard error format and tells the client when to retry", async () => {
    const app = buildTestApp({ windowMs: 60_000, limit: 1 });

    await request(app).get("/ping");
    const blocked = await request(app).get("/ping");

    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatchObject({
      code: "RATE_LIMITED",
      message: "Too many requests, please try again later",
    });
    expect(blocked.body.error.requestId).toBe(blocked.headers["x-request-id"]);

    const retryAfter = Number(blocked.headers["retry-after"]);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
  });

  it("does not count successful requests when skipSuccessfulRequests is on", async () => {
    const app = buildTestApp({ ...LIMIT_OF_TWO, skipSuccessfulRequests: true });

    for (let i = 0; i < 5; i += 1) {
      const res = await request(app).get("/maybe");
      expect(res.status).toBe(200);
    }
  });

  it("still counts failed requests when skipSuccessfulRequests is on", async () => {
    const app = buildTestApp({ ...LIMIT_OF_TWO, skipSuccessfulRequests: true });

    const first = await request(app).get("/maybe?fail=1");
    const second = await request(app).get("/maybe?fail=1");
    const third = await request(app).get("/maybe?fail=1");

    expect(first.status).toBe(401);
    expect(second.status).toBe(401);
    expect(third.status).toBe(429);
  });

  it("counts each client address separately (behind a trusted proxy)", async () => {
    const app = buildTestApp({ windowMs: 60_000, limit: 1 }, true);

    const aFirst = await request(app).get("/ping").set("X-Forwarded-For", "203.0.113.1");
    const aSecond = await request(app).get("/ping").set("X-Forwarded-For", "203.0.113.1");
    const b = await request(app).get("/ping").set("X-Forwarded-For", "203.0.113.2");

    expect(aFirst.status).toBe(200);
    expect(aSecond.status).toBe(429);
    expect(b.status).toBe(200);
  });

  it("gives every limiter its own counters", async () => {
    const appOne = buildTestApp({ windowMs: 60_000, limit: 1 });
    const appTwo = buildTestApp({ windowMs: 60_000, limit: 1 });

    await request(appOne).get("/ping");
    const exhausted = await request(appOne).get("/ping");
    const untouched = await request(appTwo).get("/ping");

    expect(exhausted.status).toBe(429);
    expect(untouched.status).toBe(200);
  });
});

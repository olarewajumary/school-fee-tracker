import type { Prisma } from "@prisma/client";
import cookieParser from "cookie-parser";
import express from "express";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { errorHandler } from "../middleware/error-handler";
import { requestLogger } from "../middleware/request-logger";
import { inRolledBackTx } from "../test/rollback";
import { createAuthRouter, DEFAULT_AUTH_LIMITS } from "./auth";
import type { AuthLimits } from "./auth";

type Db = Prisma.TransactionClient;

const LOGIN = "/api/auth/login";
const REGISTER = "/api/auth/register";

const ADMIN = { email: "admin@demo-school.test", password: "Password123!" };
const WRONG_PASSWORD = { email: ADMIN.email, password: "WrongPassword1!" };

// Tiny limits, so a test reaches them in three requests instead of eleven.
const TINY_LIMITS: AuthLimits = {
  login: { windowMs: 60_000, limit: 2, skipSuccessfulRequests: true },
  register: { windowMs: 60_000, limit: 2 },
};

function newAccount() {
  return {
    email: `limit-${randomUUID()}@test.local`,
    name: "Limit Test",
    password: "Password123!",
  };
}

function buildTestApp(db: Db, limits: AuthLimits = TINY_LIMITS) {
  const app = express();

  app.use(requestLogger);
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/auth", createAuthRouter(db, limits));
  app.use(errorHandler);

  return app;
}

describe("login rate limit", () => {
  it("blocks further attempts after too many failures, even with the right password", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);

      expect((await request(app).post(LOGIN).send(WRONG_PASSWORD)).status).toBe(401);
      expect((await request(app).post(LOGIN).send(WRONG_PASSWORD)).status).toBe(401);

      const blocked = await request(app).post(LOGIN).send(ADMIN);

      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("RATE_LIMITED");
      expect(blocked.headers["set-cookie"]).toBeUndefined();
    });
  });

  it("counts requests that fail validation too", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);

      expect((await request(app).post(LOGIN).send({})).status).toBe(400);
      expect((await request(app).post(LOGIN).send({})).status).toBe(400);
      expect((await request(app).post(LOGIN).send({})).status).toBe(429);
    });
  });

  it("does not count successful logins (positive control)", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);

      // Three successes against a limit of two.
      for (let i = 0; i < 3; i += 1) {
        const res = await request(app).post(LOGIN).send(ADMIN);
        expect(res.status).toBe(200);
      }

      // The counter is still at zero, so a wrong password is a normal 401, not a 429.
      const wrong = await request(app).post(LOGIN).send(WRONG_PASSWORD);
      expect(wrong.status).toBe(401);
    });
  });
});

describe("register rate limit", () => {
  it("blocks sign-ups after the limit, whatever the details", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);

      expect((await request(app).post(REGISTER).send(newAccount())).status).toBe(201);
      expect((await request(app).post(REGISTER).send(newAccount())).status).toBe(201);

      const blocked = await request(app).post(REGISTER).send(newAccount());
      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("RATE_LIMITED");
    });
  });
});

describe("limiter scope", () => {
  it("blocking login does not block registration or other auth routes", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);

      await request(app).post(LOGIN).send({});
      await request(app).post(LOGIN).send({});
      expect((await request(app).post(LOGIN).send({})).status).toBe(429);

      const registered = await request(app).post(REGISTER).send(newAccount());
      expect(registered.status).toBe(201);

      const me = await request(app).get("/api/auth/me");
      expect(me.status).toBe(401);
      expect(me.body.error.code).toBe("UNAUTHORIZED");
    });
  });

  it("uses the intended production limits by default", () => {
    expect(DEFAULT_AUTH_LIMITS).toEqual({
      login: { windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true },
      register: { windowMs: 60 * 60 * 1000, limit: 10 },
    });
  });
});

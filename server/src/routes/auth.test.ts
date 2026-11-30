import type { Prisma } from "@prisma/client";
import cookieParser from "cookie-parser";
import express from "express";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { errorHandler } from "../middleware/error-handler";
import { requestLogger } from "../middleware/request-logger";
import { inRolledBackTx } from "../test/rollback";
import { createAuthRouter } from "./auth";

type Db = Prisma.TransactionClient;

const PASSWORD = "Password123!";
const ADMIN = { email: "admin@demo-school.test", password: PASSWORD };

function newAccount() {
  return { email: `route-${randomUUID()}@test.local`, name: "Route Test", password: PASSWORD };
}

// The real pipeline pieces the auth routes depend on, with an injected database.
function buildTestApp(db: Db) {
  const app = express();

  app.use(requestLogger);
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/auth", createAuthRouter(db));
  app.use(errorHandler);

  return app;
}

function setCookieHeaders(res: request.Response): string[] {
  const raw = res.headers["set-cookie"] as unknown;

  if (Array.isArray(raw)) return raw as string[];
  return typeof raw === "string" ? [raw] : [];
}

function refreshCookie(res: request.Response): string | undefined {
  return setCookieHeaders(res).find((cookie) => cookie.startsWith("refresh_token="));
}

// "refresh_token=abc; Path=...; HttpOnly" -> "refresh_token=abc" (what a browser sends back)
function cookieNameValue(setCookie: string | undefined): string {
  return (setCookie ?? "").split(";")[0] ?? "";
}

function isCleared(cookie: string | undefined): boolean {
  return (
    cookie !== undefined &&
    cookie.startsWith("refresh_token=;") &&
    cookie.includes("Expires=Thu, 01 Jan 1970")
  );
}

describe("POST /api/auth/register", () => {
  it("creates a PARENT, returns a token, and sets the refresh cookie (never in the body)", async () => {
    await inRolledBackTx(async (tx) => {
      const account = newAccount();

      const res = await request(buildTestApp(tx)).post("/api/auth/register").send(account);

      expect(res.status).toBe(201);
      expect(res.body.user).toEqual({
        id: expect.any(String),
        email: account.email,
        name: account.name,
        role: "PARENT",
      });
      expect(typeof res.body.accessToken).toBe("string");
      expect(JSON.stringify(res.body)).not.toContain("refresh");

      const cookie = refreshCookie(res);
      expect(cookie).toBeDefined();
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Path=/api/auth");
      expect(cookie).toContain("SameSite=Lax");
    });
  });

  it("rejects a bad body with 400 and names every bad field", async () => {
    await inRolledBackTx(async (tx) => {
      const res = await request(buildTestApp(tx))
        .post("/api/auth/register")
        .send({ email: "nope", name: "", password: "short" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");

      const paths = res.body.error.details.map((d: { path: string }) => d.path);
      expect(paths).toEqual(expect.arrayContaining(["body.email", "body.name", "body.password"]));
      expect(refreshCookie(res)).toBeUndefined();
    });
  });

  it("rejects a duplicate email with 409", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);
      const account = newAccount();

      await request(app).post("/api/auth/register").send(account);
      const res = await request(app).post("/api/auth/register").send(account);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("CONFLICT");
    });
  });

  it("ignores a role sent in the body: public registration can only create PARENT", async () => {
    await inRolledBackTx(async (tx) => {
      const res = await request(buildTestApp(tx))
        .post("/api/auth/register")
        .send({ ...newAccount(), role: "ADMIN" });

      expect(res.status).toBe(201);
      expect(res.body.user.role).toBe("PARENT");
    });
  });
});

describe("POST /api/auth/login", () => {
  it("logs in a seeded user and sets the refresh cookie (positive control)", async () => {
    await inRolledBackTx(async (tx) => {
      const res = await request(buildTestApp(tx)).post("/api/auth/login").send(ADMIN);

      expect(res.status).toBe(200);
      expect(res.body.user.role).toBe("ADMIN");
      expect(typeof res.body.accessToken).toBe("string");
      expect(refreshCookie(res)).toBeDefined();
    });
  });

  it("answers a wrong password with the generic 401 and sets no cookie", async () => {
    await inRolledBackTx(async (tx) => {
      const res = await request(buildTestApp(tx))
        .post("/api/auth/login")
        .send({ email: ADMIN.email, password: "WrongPassword1!" });

      expect(res.status).toBe(401);
      expect(res.body.error.message).toBe("Invalid email or password");
      expect(refreshCookie(res)).toBeUndefined();
    });
  });

  it("rejects a body with missing fields with 400", async () => {
    await inRolledBackTx(async (tx) => {
      const res = await request(buildTestApp(tx)).post("/api/auth/login").send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_ERROR");
    });
  });
});

describe("GET /api/auth/me", () => {
  it("returns the current user for a valid access token", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);
      const account = newAccount();
      const registered = await request(app).post("/api/auth/register").send(account);

      const res = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${registered.body.accessToken}`);

      expect(res.status).toBe(200);
      expect(res.body.user).toEqual({
        id: registered.body.user.id,
        email: account.email,
        name: account.name,
        role: "PARENT",
      });
    });
  });

  it("rejects a request with no token", async () => {
    await inRolledBackTx(async (tx) => {
      const res = await request(buildTestApp(tx)).get("/api/auth/me");

      expect(res.status).toBe(401);
    });
  });

  it("rejects a valid token once the account has been deactivated", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);
      const registered = await request(app).post("/api/auth/register").send(newAccount());
      await tx.user.update({ where: { id: registered.body.user.id }, data: { isActive: false } });

      const res = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${registered.body.accessToken}`);

      expect(res.status).toBe(401);
    });
  });
});

describe("POST /api/auth/refresh", () => {
  it("rotates the cookie and returns a working access token", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);
      // An agent keeps cookies between requests, like a browser does.
      const browser = request.agent(app);

      const login = await browser.post("/api/auth/login").send(ADMIN);
      const first = cookieNameValue(refreshCookie(login));

      const refreshed = await browser.post("/api/auth/refresh");
      const second = cookieNameValue(refreshCookie(refreshed));

      expect(refreshed.status).toBe(200);
      expect(second.startsWith("refresh_token=")).toBe(true);
      expect(second).not.toBe(first);

      const me = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${refreshed.body.accessToken}`);
      expect(me.status).toBe(200);
    });
  });

  it("rejects a request with no cookie", async () => {
    await inRolledBackTx(async (tx) => {
      const res = await request(buildTestApp(tx)).post("/api/auth/refresh");

      expect(res.status).toBe(401);
      expect(res.body.error.message).toBe("Invalid or expired session");
    });
  });

  it("treats a replayed old cookie as theft: 401, cookie cleared, newer cookie dead too", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);

      const login = await request(app).post("/api/auth/login").send(ADMIN);
      const oldCookie = cookieNameValue(refreshCookie(login));

      const rotated = await request(app).post("/api/auth/refresh").set("Cookie", oldCookie);
      expect(rotated.status).toBe(200);
      const newCookie = cookieNameValue(refreshCookie(rotated));

      const replay = await request(app).post("/api/auth/refresh").set("Cookie", oldCookie);
      expect(replay.status).toBe(401);
      expect(isCleared(refreshCookie(replay))).toBe(true);

      const afterTheft = await request(app).post("/api/auth/refresh").set("Cookie", newCookie);
      expect(afterTheft.status).toBe(401);
    });
  });

  it("keeps the cookie when the failure is a server problem, not a refused token", async () => {
    // A database that always fails. No transaction is needed because nothing is stored.
    const brokenDb = {
      refreshToken: { findUnique: () => Promise.reject(new Error("database is down")) },
    } as unknown as Db;

    const res = await request(buildTestApp(brokenDb))
      .post("/api/auth/refresh")
      .set("Cookie", "refresh_token=some-token");

    expect(res.status).toBe(500);
    expect(res.body.error.message).toBe("Internal server error");
    expect(setCookieHeaders(res)).toEqual([]);
  });
});

describe("POST /api/auth/logout", () => {
  it("revokes the session, clears the cookie and answers 204", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);

      const login = await request(app).post("/api/auth/login").send(ADMIN);
      const cookie = cookieNameValue(refreshCookie(login));

      const out = await request(app).post("/api/auth/logout").set("Cookie", cookie);
      expect(out.status).toBe(204);
      expect(isCleared(refreshCookie(out))).toBe(true);

      const after = await request(app).post("/api/auth/refresh").set("Cookie", cookie);
      expect(after.status).toBe(401);
    });
  });

  it("answers 204 even when there is no cookie", async () => {
    await inRolledBackTx(async (tx) => {
      const res = await request(buildTestApp(tx)).post("/api/auth/logout");

      expect(res.status).toBe(204);
    });
  });
});

describe("auth routes in the real app", () => {
  it("are mounted at /api/auth: /me without a token is a 401, not a 404", async () => {
    const res = await request(createApp()).get("/api/auth/me");

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("reads cookies: /refresh without a cookie is a 401, not a 404", async () => {
    const res = await request(createApp()).post("/api/auth/refresh");

    expect(res.status).toBe(401);
  });
});

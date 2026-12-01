import type { Prisma } from "@prisma/client";
import express from "express";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { verifyPassword } from "../lib/password";
import { signAccessToken } from "../lib/tokens";
import { errorHandler } from "../middleware/error-handler";
import { requestLogger } from "../middleware/request-logger";
import { inRolledBackTx } from "../test/rollback";
import { createUsersRouter } from "./users";

type Db = Prisma.TransactionClient;
type Role = "ADMIN" | "TEACHER" | "PARENT";

const PASSWORD = "Password123!";

// The token is signed with the real secret but the user id need not exist:
// authenticate trusts the signed token and does not query the database.
const bearer = (role: Role) => `Bearer ${signAccessToken({ id: randomUUID(), role })}`;

function newUser(overrides: Record<string, unknown> = {}) {
  return {
    email: `route-${randomUUID()}@test.local`,
    name: "Route User",
    password: PASSWORD,
    role: "TEACHER",
    ...overrides,
  };
}

function buildTestApp(db?: Db) {
  const app = express();

  app.use(requestLogger);
  app.use(express.json());
  app.use("/api/users", createUsersRouter(db));
  app.use(errorHandler);

  return app;
}

describe("access control", () => {
  it("rejects a request with no token", async () => {
    const res = await request(buildTestApp()).get("/api/users");

    expect(res.status).toBe(401);
  });

  it.each(["TEACHER", "PARENT"] as const)("forbids a %s from listing users", async (role) => {
    const res = await request(buildTestApp()).get("/api/users").set("Authorization", bearer(role));

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });

  it.each(["TEACHER", "PARENT"] as const)(
    "forbids a %s from creating users, and nothing is created",
    async (role) => {
      await inRolledBackTx(async (tx) => {
        const body = newUser();

        const res = await request(buildTestApp(tx))
          .post("/api/users")
          .set("Authorization", bearer(role))
          .send(body);

        expect(res.status).toBe(403);
        expect(await tx.user.findUnique({ where: { email: body.email } })).toBeNull();
      });
    },
  );

  it("answers 401, not 400, to an anonymous request with a bad body", async () => {
    const res = await request(buildTestApp()).post("/api/users").send({});

    expect(res.status).toBe(401);
  });
});

describe("GET /api/users", () => {
  it("lets an admin list users, without any password hash (positive control)", async () => {
    await inRolledBackTx(async (tx) => {
      const res = await request(buildTestApp(tx))
        .get("/api/users")
        .set("Authorization", bearer("ADMIN"));

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeGreaterThan(0);
      expect(res.body.pagination.total).toBe(await tx.user.count());
      expect(JSON.stringify(res.body)).not.toContain("passwordHash");
      expect(JSON.stringify(res.body)).not.toContain("$2");
    });
  });

  it("filters by role", async () => {
    await inRolledBackTx(async (tx) => {
      const res = await request(buildTestApp(tx))
        .get("/api/users?role=PARENT")
        .set("Authorization", bearer("ADMIN"));

      expect(res.status).toBe(200);
      expect(res.body.data.every((user: { role: string }) => user.role === "PARENT")).toBe(true);
      expect(res.body.pagination.total).toBe(await tx.user.count({ where: { role: "PARENT" } }));
    });
  });

  it.each([
    ["role=BOSS", "query.role"],
    ["pageSize=101", "query.pageSize"],
  ])("rejects the query %s with 400", async (query, path) => {
    const res = await request(buildTestApp())
      .get(`/api/users?${query}`)
      .set("Authorization", bearer("ADMIN"));

    expect(res.status).toBe(400);

    const paths = res.body.error.details.map((d: { path: string }) => d.path);
    expect(paths).toContain(path);
  });
});

describe("POST /api/users", () => {
  it("creates an account and answers 201 with no password hash", async () => {
    await inRolledBackTx(async (tx) => {
      const body = newUser({ role: "TEACHER" });

      const res = await request(buildTestApp(tx))
        .post("/api/users")
        .set("Authorization", bearer("ADMIN"))
        .send(body);

      expect(res.status).toBe(201);
      expect(res.body.user).toMatchObject({ email: body.email, name: body.name, role: "TEACHER" });
      expect(JSON.stringify(res.body)).not.toContain("passwordHash");

      const row = await tx.user.findUniqueOrThrow({ where: { email: body.email } });
      expect(await verifyPassword(PASSWORD, row.passwordHash)).toBe(true);
    });
  });

  it("rejects a bad body with 400 and names every bad field", async () => {
    await inRolledBackTx(async (tx) => {
      const res = await request(buildTestApp(tx))
        .post("/api/users")
        .set("Authorization", bearer("ADMIN"))
        .send({ email: "nope", name: "", password: "short", role: "BOSS" });

      expect(res.status).toBe(400);

      const paths = res.body.error.details.map((d: { path: string }) => d.path);
      expect(paths).toEqual(
        expect.arrayContaining(["body.email", "body.name", "body.password", "body.role"]),
      );
    });
  });

  it("rejects a duplicate email with 409", async () => {
    await inRolledBackTx(async (tx) => {
      const app = buildTestApp(tx);
      const body = newUser();

      await request(app).post("/api/users").set("Authorization", bearer("ADMIN")).send(body);
      const res = await request(app)
        .post("/api/users")
        .set("Authorization", bearer("ADMIN"))
        .send(body);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("CONFLICT");
    });
  });

  it("ignores fields it does not know, such as passwordHash and isActive", async () => {
    await inRolledBackTx(async (tx) => {
      const body = newUser({ passwordHash: "hacked", isActive: false });

      const res = await request(buildTestApp(tx))
        .post("/api/users")
        .set("Authorization", bearer("ADMIN"))
        .send(body);

      expect(res.status).toBe(201);

      const row = await tx.user.findUniqueOrThrow({ where: { email: body.email } });
      expect(row.passwordHash).not.toBe("hacked");
      expect(row.isActive).toBe(true);
    });
  });
});

describe("users routes in the real app", () => {
  it("are mounted at /api/users: no token is a 401, not a 404", async () => {
    const res = await request(createApp()).get("/api/users");

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });
});

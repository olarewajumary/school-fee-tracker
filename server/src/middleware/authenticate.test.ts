import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { signAccessToken } from "../lib/tokens";
import { authenticate, requireRole } from "./authenticate";
import { errorHandler } from "./error-handler";
import { requestLogger } from "./request-logger";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SECRET = "b".repeat(32);

const tokenFor = (role: "ADMIN" | "TEACHER" | "PARENT") => signAccessToken({ id: USER_ID, role });

function toBase64Url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

// `reached` is called by every protected handler, so tests can prove a rejected
// request never got as far as the route code.
function buildTestApp(reached: () => void = () => undefined) {
  const app = express();

  app.use(requestLogger);

  app.get("/me", authenticate, (req, res) => {
    reached();
    res.json({ user: req.user });
  });

  app.get("/admin-only", authenticate, requireRole("ADMIN"), (_req, res) => {
    reached();
    res.json({ ok: true });
  });

  app.get("/staff", authenticate, requireRole("ADMIN", "TEACHER"), (_req, res) => {
    reached();
    res.json({ ok: true });
  });

  // Deliberately missing `authenticate`, to prove requireRole fails closed.
  app.get("/misconfigured", requireRole("ADMIN"), (_req, res) => {
    reached();
    res.json({ ok: true });
  });

  app.use(errorHandler);

  return app;
}

describe("authenticate", () => {
  it("accepts a valid token and puts the user id and role on req.user (positive control)", async () => {
    const response = await request(buildTestApp())
      .get("/me")
      .set("Authorization", `Bearer ${tokenFor("PARENT")}`);

    expect(response.status).toBe(200);
    expect(response.body.user).toEqual({ id: USER_ID, role: "PARENT" });
  });

  it("accepts the 'bearer' scheme in any letter case", async () => {
    const response = await request(buildTestApp())
      .get("/me")
      .set("Authorization", `bearer ${tokenFor("TEACHER")}`);

    expect(response.status).toBe(200);
    expect(response.body.user.role).toBe("TEACHER");
  });

  it("rejects a request with no Authorization header", async () => {
    const response = await request(buildTestApp()).get("/me");

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it.each(["Basic abc123", "Bearer", "Bearer two tokens", "Token abc123"])(
    "rejects the malformed header %j",
    async (header) => {
      const response = await request(buildTestApp()).get("/me").set("Authorization", header);

      expect(response.status).toBe(401);
    },
  );

  it("rejects a token that is not a JWT", async () => {
    const response = await request(buildTestApp())
      .get("/me")
      .set("Authorization", "Bearer not-a-real-token");

    expect(response.status).toBe(401);
  });

  it("rejects a token signed with a different secret", async () => {
    const token = signAccessToken({ id: USER_ID, role: "ADMIN" }, { secret: OTHER_SECRET });

    const response = await request(buildTestApp())
      .get("/me")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(401);
  });

  it("rejects an expired token", async () => {
    const token = signAccessToken({ id: USER_ID, role: "ADMIN" }, { ttlSeconds: -10 });

    const response = await request(buildTestApp())
      .get("/me")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(401);
  });

  it("rejects a token whose payload was edited to claim ADMIN", async () => {
    const [header, , signature] = tokenFor("PARENT").split(".");
    const forgedPayload = toBase64Url({ sub: USER_ID, role: "ADMIN" });

    const response = await request(buildTestApp())
      .get("/admin-only")
      .set("Authorization", `Bearer ${header}.${forgedPayload}.${signature}`);

    expect(response.status).toBe(401);
  });

  it("never runs the route handler when authentication fails", async () => {
    const reached = vi.fn();

    await request(buildTestApp(reached)).get("/me");
    await request(buildTestApp(reached)).get("/me").set("Authorization", "Bearer garbage");

    expect(reached).not.toHaveBeenCalled();
  });

  it("answers in the standard error format, with a request id", async () => {
    const response = await request(buildTestApp()).get("/me");

    expect(response.body.error).toMatchObject({ code: "UNAUTHORIZED" });
    expect(response.body.error.requestId).toBe(response.headers["x-request-id"]);
  });
});

describe("requireRole", () => {
  it("lets the allowed role through (positive control)", async () => {
    const response = await request(buildTestApp())
      .get("/admin-only")
      .set("Authorization", `Bearer ${tokenFor("ADMIN")}`);

    expect(response.status).toBe(200);
  });

  it("answers 403, not 401, when the user is logged in but has the wrong role", async () => {
    const reached = vi.fn();

    const response = await request(buildTestApp(reached))
      .get("/admin-only")
      .set("Authorization", `Bearer ${tokenFor("PARENT")}`);

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("FORBIDDEN");
    expect(reached).not.toHaveBeenCalled();
  });

  it("allows any of several listed roles and blocks the rest", async () => {
    const app = buildTestApp();

    const admin = await request(app)
      .get("/staff")
      .set("Authorization", `Bearer ${tokenFor("ADMIN")}`);
    const teacher = await request(app)
      .get("/staff")
      .set("Authorization", `Bearer ${tokenFor("TEACHER")}`);
    const parent = await request(app)
      .get("/staff")
      .set("Authorization", `Bearer ${tokenFor("PARENT")}`);

    expect(admin.status).toBe(200);
    expect(teacher.status).toBe(200);
    expect(parent.status).toBe(403);
  });

  it("fails closed with 401 if it is used without authenticate in front of it", async () => {
    const reached = vi.fn();

    const response = await request(buildTestApp(reached))
      .get("/misconfigured")
      .set("Authorization", `Bearer ${tokenFor("ADMIN")}`);

    expect(response.status).toBe(401);
    expect(reached).not.toHaveBeenCalled();
  });

  it("does not reveal which role would be required in the 403 response", async () => {
    const response = await request(buildTestApp())
      .get("/admin-only")
      .set("Authorization", `Bearer ${tokenFor("PARENT")}`);

    expect(JSON.stringify(response.body)).not.toContain("ADMIN");
  });
});

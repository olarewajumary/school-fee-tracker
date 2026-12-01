import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AppError } from "../errors/app-error";
import { verifyPassword } from "../lib/password";
import { inRolledBackTx } from "../test/rollback";
import { login } from "./auth-service";
import { createUser, listUsers } from "./user-service";

const PASSWORD = "Password123!";
const ALL = { page: 1, pageSize: 100 };

const uniqueEmail = () => `user-${randomUUID()}@test.local`;
const uniqueToken = () => `zq${randomUUID().slice(0, 8)}`;

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the promise to reject");
}

describe("createUser", () => {
  it("creates an account with the chosen role and a clean email, and returns no password hash", async () => {
    await inRolledBackTx(async (tx) => {
      const email = uniqueEmail();

      const user = await createUser(
        {
          email: `  ${email.toUpperCase()}  `,
          name: "  New Teacher  ",
          password: PASSWORD,
          role: "TEACHER",
        },
        tx,
      );

      expect(user).toEqual({
        id: expect.any(String),
        email,
        name: "New Teacher",
        role: "TEACHER",
        isActive: true,
        createdAt: expect.any(Date),
      });

      const session = await login({ email, password: PASSWORD }, tx);
      expect(session.user.id).toBe(user.id);
      expect(session.user.role).toBe("TEACHER");
    });
  });

  it("stores a bcrypt hash, never the password", async () => {
    await inRolledBackTx(async (tx) => {
      const user = await createUser(
        { email: uniqueEmail(), name: "Hash Check", password: PASSWORD, role: "PARENT" },
        tx,
      );

      const row = await tx.user.findUniqueOrThrow({ where: { id: user.id } });

      expect(row.passwordHash).not.toContain(PASSWORD);
      expect(row.passwordHash).toMatch(/^\$2[aby]\$12\$/);
      expect(await verifyPassword(PASSWORD, row.passwordHash)).toBe(true);
    });
  });

  it.each(["ADMIN", "TEACHER", "PARENT"] as const)("can create a %s", async (role) => {
    await inRolledBackTx(async (tx) => {
      const user = await createUser(
        { email: uniqueEmail(), name: "Role Check", password: PASSWORD, role },
        tx,
      );

      expect(user.role).toBe(role);
    });
  });

  it("rejects a duplicate email, even in different letter case, with 409", async () => {
    await inRolledBackTx(async (tx) => {
      const email = uniqueEmail();
      await createUser({ email, name: "First", password: PASSWORD, role: "PARENT" }, tx);

      const error = await rejection(
        createUser(
          { email: email.toUpperCase(), name: "Second", password: PASSWORD, role: "PARENT" },
          tx,
        ),
      );

      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ status: 409, code: "CONFLICT" });
    });
  });
});

describe("listUsers", () => {
  it("filters by role and counts only that role", async () => {
    await inRolledBackTx(async (tx) => {
      const expected = await tx.user.count({ where: { role: "TEACHER" } });

      const result = await listUsers({ ...ALL, role: "TEACHER" }, tx);

      expect(expected).toBeGreaterThan(0);
      expect(result.pagination.total).toBe(expected);
      expect(result.data).toHaveLength(expected);
      expect(result.data.every((user) => user.role === "TEACHER")).toBe(true);
    });
  });

  it("returns only the safe columns", async () => {
    await inRolledBackTx(async (tx) => {
      const result = await listUsers(ALL, tx);

      expect(result.data.length).toBeGreaterThan(0);
      for (const user of result.data) {
        expect(Object.keys(user).sort()).toEqual([
          "createdAt",
          "email",
          "id",
          "isActive",
          "name",
          "role",
        ]);
      }
    });
  });

  it("searches by name, ignoring letter case", async () => {
    await inRolledBackTx(async (tx) => {
      const token = uniqueToken();
      const created = await createUser(
        { email: uniqueEmail(), name: `Findable ${token}`, password: PASSWORD, role: "PARENT" },
        tx,
      );

      const result = await listUsers({ ...ALL, search: token.toUpperCase() }, tx);

      expect(result.data.map((user) => user.id)).toEqual([created.id]);
    });
  });

  it("searches by email", async () => {
    await inRolledBackTx(async (tx) => {
      const token = uniqueToken();
      const created = await createUser(
        { email: `${token}@test.local`, name: "Plain Name", password: PASSWORD, role: "PARENT" },
        tx,
      );

      const result = await listUsers({ ...ALL, search: token }, tx);

      expect(result.data.map((user) => user.id)).toEqual([created.id]);
    });
  });

  it("returns an empty page when nothing matches", async () => {
    await inRolledBackTx(async (tx) => {
      const result = await listUsers({ ...ALL, search: `no-such-${randomUUID()}` }, tx);

      expect(result.data).toEqual([]);
      expect(result.pagination.total).toBe(0);
      expect(result.pagination.totalPages).toBe(0);
    });
  });

  it("treats an empty search as no filter", async () => {
    await inRolledBackTx(async (tx) => {
      const result = await listUsers({ ...ALL, search: "" }, tx);

      expect(result.pagination.total).toBe(await tx.user.count());
    });
  });

  it("pages through all users, each appearing exactly once", async () => {
    await inRolledBackTx(async (tx) => {
      const total = await tx.user.count();
      const first = await listUsers({ page: 1, pageSize: 3 }, tx);

      expect(first.data).toHaveLength(3);
      expect(first.pagination).toEqual({
        page: 1,
        pageSize: 3,
        total,
        totalPages: Math.ceil(total / 3),
      });

      const ids: string[] = [];
      for (let page = 1; page <= first.pagination.totalPages; page += 1) {
        const result = await listUsers({ page, pageSize: 3 }, tx);
        ids.push(...result.data.map((user) => user.id));
      }

      expect(ids).toHaveLength(total);
      expect(new Set(ids).size).toBe(total);
    });
  });
});

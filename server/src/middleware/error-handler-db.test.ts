import { Prisma } from "@prisma/client";
import express from "express";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { inRolledBackTx } from "../test/rollback";
import { errorHandler } from "./error-handler";
import { requestLogger } from "./request-logger";

// Builds an app whose only route throws the given error, then calls it.
function responseFor(error: unknown) {
  const app = express();

  app.use(requestLogger);
  app.get("/boom", () => {
    throw error;
  });
  app.use(errorHandler);

  return request(app).get("/boom");
}

// Runs a query that the database must refuse, and returns the REAL error Prisma produced.
// The transaction is rolled back, so nothing is ever saved.
async function realDatabaseError(
  run: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<unknown> {
  let captured: unknown;

  await inRolledBackTx(async (tx) => {
    try {
      await run(tx);
    } catch (error) {
      captured = error;
    }
  });

  if (captured === undefined) {
    throw new Error("Expected the database to refuse this query, but it succeeded");
  }
  return captured;
}

const CONSTRAINT_NAME = "students_class_id_fkey";

describe("foreign-key errors", () => {
  it("maps a hand-built P2003 to 409 and hides the constraint and table names", async () => {
    const error = new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", {
      code: "P2003",
      clientVersion: "test",
      meta: { field_name: CONSTRAINT_NAME },
    });

    const res = await responseFor(error);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
    expect(JSON.stringify(res.body)).not.toContain(CONSTRAINT_NAME);
    expect(res.body.error.details).toBeUndefined();
  });

  it("maps a hand-built Postgres 23001 (restrict violation) to 409", async () => {
    const error = new Prisma.PrismaClientUnknownRequestError(
      'ConnectorError { kind: QueryError(PostgresError { code: "23001", message: "violates RESTRICT" }) }',
      { clientVersion: "test" },
    );

    const res = await responseFor(error);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
  });

  it("maps the REAL error from pointing at a class that does not exist to 409", async () => {
    const error = await realDatabaseError((tx) =>
      tx.student.create({
        data: {
          studentNumber: `FK-${randomUUID()}`,
          firstName: "Test",
          lastName: "Student",
          classId: randomUUID(),
        },
      }),
    );

    const res = await responseFor(error);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
    expect(JSON.stringify(res.body)).not.toContain("fkey");
  });

  it("maps the REAL error from deleting a student who has payments to 409", async () => {
    const error = await realDatabaseError(async (tx) => {
      const payment = await tx.payment.findFirstOrThrow({ select: { studentId: true } });
      return tx.student.delete({ where: { id: payment.studentId } });
    });

    const res = await responseFor(error);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CONFLICT");
    expect(JSON.stringify(res.body)).not.toContain("payments_student_id_fkey");
  });

  it("still answers 500 for an unknown database error that is not a foreign-key problem", async () => {
    const error = new Prisma.PrismaClientUnknownRequestError(
      'ConnectorError { kind: QueryError(PostgresError { code: "57014", message: "canceled" }) }',
      { clientVersion: "test" },
    );

    const res = await responseFor(error);

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("INTERNAL_ERROR");
    expect(res.body.error.message).toBe("Internal server error");
  });
});

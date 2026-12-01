import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { idParamsSchema } from "./common";

describe("idParamsSchema", () => {
  it("accepts a real UUID (positive control)", () => {
    const id = randomUUID();

    expect(idParamsSchema.parse({ id })).toEqual({ id });
  });

  it.each(["", "123", "not-a-uuid", `${randomUUID()}x`])("rejects the id %j", (id) => {
    expect(idParamsSchema.safeParse({ id }).success).toBe(false);
  });
});

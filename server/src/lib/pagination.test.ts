import { describe, expect, it } from "vitest";
import { buildPage, paginationQuerySchema, toSkipTake } from "./pagination";

describe("paginationQuerySchema", () => {
  it("defaults to page 1 with 20 rows", () => {
    expect(paginationQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
  });

  it("turns query-string text into numbers", () => {
    expect(paginationQuerySchema.parse({ page: "3", pageSize: "50" })).toEqual({
      page: 3,
      pageSize: 50,
    });
  });

  it("accepts the largest allowed values (positive control for the rejections below)", () => {
    expect(paginationQuerySchema.parse({ page: "100000", pageSize: "100" })).toEqual({
      page: 100000,
      pageSize: 100,
    });
  });

  it.each([
    { page: "0" },
    { page: "-1" },
    { page: "1.5" },
    { page: "abc" },
    { page: "100001" },
    { pageSize: "0" },
    { pageSize: "101" },
    { pageSize: "abc" },
  ])("rejects %j", (input) => {
    expect(paginationQuerySchema.safeParse(input).success).toBe(false);
  });
});

describe("toSkipTake", () => {
  it.each([
    [
      { page: 1, pageSize: 20 },
      { skip: 0, take: 20 },
    ],
    [
      { page: 3, pageSize: 20 },
      { skip: 40, take: 20 },
    ],
    [
      { page: 2, pageSize: 50 },
      { skip: 50, take: 50 },
    ],
  ])("turns %j into %j", (input, expected) => {
    expect(toSkipTake(input)).toEqual(expected);
  });
});

describe("buildPage", () => {
  it("returns the rows unchanged, with the pagination details", () => {
    const page = buildPage(["a", "b"], 41, { page: 1, pageSize: 20 });

    expect(page.data).toEqual(["a", "b"]);
    expect(page.pagination).toEqual({ page: 1, pageSize: 20, total: 41, totalPages: 3 });
  });

  it.each([
    [0, 0],
    [1, 1],
    [40, 2],
    [41, 3],
  ])("with %i rows in total there are %i pages of 20", (total, totalPages) => {
    const page = buildPage([], total, { page: 1, pageSize: 20 });

    expect(page.pagination.totalPages).toBe(totalPages);
  });
});

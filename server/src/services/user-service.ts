import type { Prisma } from "@prisma/client";
import { prisma } from "../db/client";
import { conflict } from "../errors/app-error";
import { buildPage, toSkipTake } from "../lib/pagination";
import type { Paginated } from "../lib/pagination";
import { hashPassword } from "../lib/password";
import type { CreateUserInput, ListUsersQuery } from "../schemas/users";

type Db = Prisma.TransactionClient;

const ADMIN_USER_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  isActive: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

export type AdminUserView = Prisma.UserGetPayload<{ select: typeof ADMIN_USER_SELECT }>;

export async function createUser(input: CreateUserInput, db: Db = prisma): Promise<AdminUserView> {
  const email = input.email.trim().toLowerCase();

  const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    throw conflict("An account with this email already exists");
  }

  return db.user.create({
    data: {
      email,
      name: input.name.trim(),
      passwordHash: await hashPassword(input.password),
      role: input.role,
    },
    select: ADMIN_USER_SELECT,
  });
}

export async function listUsers(
  query: ListUsersQuery,
  db: Db = prisma,
): Promise<Paginated<AdminUserView>> {
  const where: Prisma.UserWhereInput = {
    ...(query.role ? { role: query.role } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: "insensitive" } },
            { email: { contains: query.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };

  const total = await db.user.count({ where });
  const data = await db.user.findMany({
    where,
    select: ADMIN_USER_SELECT,
    orderBy: [{ name: "asc" }, { id: "asc" }],
    ...toSkipTake(query),
  });

  return buildPage(data, total, query);
}

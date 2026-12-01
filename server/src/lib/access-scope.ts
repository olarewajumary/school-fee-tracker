import type { Prisma } from "@prisma/client";
import type { AuthUser } from "../middleware/authenticate";

// Row-level rules. Each function returns a Prisma `where` filter that is merged into every
// query, so a user can only ever load rows they are allowed to see. Every endpoint that
// reads students or classes uses these, so the rule lives in exactly one place.

export function studentScope(user: AuthUser): Prisma.StudentWhereInput {
  switch (user.role) {
    case "ADMIN":
      return {};
    case "TEACHER":
      return { schoolClass: { teacherId: user.id } };
    case "PARENT":
      return { parentId: user.id };
    default:
      // Fail closed: an unknown role matches no rows at all, never every row.
      return { id: { in: [] } };
  }
}

export function classScope(user: AuthUser): Prisma.SchoolClassWhereInput {
  switch (user.role) {
    case "ADMIN":
      return {};
    case "TEACHER":
      return { teacherId: user.id };
    case "PARENT":
      // A parent can see the classes their own children are in, and no others.
      return { students: { some: { parentId: user.id } } };
    default:
      return { id: { in: [] } };
  }
}

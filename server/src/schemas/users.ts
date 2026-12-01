import { z } from "zod";
import { paginationQuerySchema } from "../lib/pagination";
import { registerSchema } from "./auth";

const roleSchema = z.enum(["ADMIN", "TEACHER", "PARENT"]);

// Same email, name and password rules as public registration (including the 72-byte password
// limit), plus the role that only an admin may choose.
export const createUserSchema = registerSchema.extend({ role: roleSchema });

export const listUsersQuerySchema = paginationQuerySchema.extend({
  role: roleSchema.optional(),
  search: z.string().trim().max(100).optional(),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

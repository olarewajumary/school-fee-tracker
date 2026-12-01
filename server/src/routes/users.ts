import type { Prisma } from "@prisma/client";
import { Router } from "express";
import { prisma } from "../db/client";
import { authenticate, requireRole } from "../middleware/authenticate";
import { validate } from "../middleware/validate";
import { createUserSchema, listUsersQuerySchema } from "../schemas/users";
import type { CreateUserInput, ListUsersQuery } from "../schemas/users";
import * as userService from "../services/user-service";

type Db = Prisma.TransactionClient;

export function createUsersRouter(db: Db = prisma) {
  const router = Router();

  router.use(authenticate, requireRole("ADMIN"));

  router.post("/", validate({ body: createUserSchema }), async (req, res) => {
    const user = await userService.createUser(req.body as CreateUserInput, db);

    res.status(201).json({ user });
  });

  router.get("/", validate({ query: listUsersQuerySchema }), async (req, res) => {
    res.json(await userService.listUsers(req.query as unknown as ListUsersQuery, db));
  });

  return router;
}

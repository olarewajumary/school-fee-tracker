import type { Role } from "@prisma/client";
import type { RequestHandler } from "express";
import { forbidden, unauthorized } from "../errors/app-error";
import { verifyAccessToken } from "../lib/tokens";

export type AuthUser = { id: string; role: Role };

// Tells TypeScript that Express requests can carry a `user`. It is optional because
// requests that have not passed through `authenticate` have no user yet.
declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser;
  }
}

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;

export const authenticate: RequestHandler = (req, _res, next) => {
  const header = req.headers.authorization;

  if (!header) {
    next(unauthorized());
    return;
  }

  const match = BEARER_PATTERN.exec(header);

  if (!match?.[1]) {
    next(unauthorized("Invalid or expired token"));
    return;
  }

  try {
    const payload = verifyAccessToken(match[1]);
    req.user = { id: payload.sub, role: payload.role };
    next();
  } catch (error) {
    // verifyAccessToken throws the generic 401 AppError, so the error handler formats it.
    next(error);
  }
};

export function requireRole(...allowedRoles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) {
      // Safety net: someone used requireRole without authenticate in front of it.
      next(unauthorized());
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      next(forbidden());
      return;
    }

    next();
  };
}

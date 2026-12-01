import type { Prisma } from "@prisma/client";
import type { CookieOptions, Response } from "express";
import { Router } from "express";
import { config } from "../config";
import { prisma } from "../db/client";
import { AppError, unauthorized } from "../errors/app-error";
import { authenticate } from "../middleware/authenticate";
import { createRateLimiter } from "../middleware/rate-limit";
import type { LimiterOptions } from "../middleware/rate-limit";
import { validate } from "../middleware/validate";
import { loginSchema, registerSchema } from "../schemas/auth";
import type { LoginInput, RegisterInput } from "../schemas/auth";
import * as authService from "../services/auth-service";
import type { Session } from "../services/auth-service";

type Db = Prisma.TransactionClient;

export type AuthLimits = { login: LimiterOptions; register: LimiterOptions };

export const DEFAULT_AUTH_LIMITS: AuthLimits = {
  // Only FAILED logins count, so normal use never trips it.
  login: { windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true },
  register: { windowMs: 60 * 60 * 1000, limit: 10 },
};

const REFRESH_COOKIE = "refresh_token";
const isProduction = config.NODE_ENV === "production";

// httpOnly: JavaScript on the page cannot read it, so an XSS bug cannot steal the session.
// path: the browser sends it only to /api/auth/*, not to every API call.
// secure + sameSite "none" in production: the frontend (Vercel) and the API (Render) are
// different sites, so the cookie must be allowed to travel cross-site, and only over HTTPS.
const baseCookie: CookieOptions = {
  httpOnly: true,
  secure: isProduction,
  sameSite: isProduction ? "none" : "lax",
  path: "/api/auth",
};

function setRefreshCookie(res: Response, session: Session): void {
  res.cookie(REFRESH_COOKIE, session.refreshToken, {
    ...baseCookie,
    expires: session.refreshExpiresAt,
  });
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, baseCookie);
}

function readRefreshCookie(cookies: unknown): string | undefined {
  if (typeof cookies !== "object" || cookies === null) return undefined;

  const value = (cookies as Record<string, unknown>)[REFRESH_COOKIE];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

// The refresh token is never in the body: only the user and the short-lived access token.
function sessionBody(session: Session) {
  return { user: session.user, accessToken: session.accessToken };
}

// `db` defaults to the real client. Tests pass a transaction client that is always rolled back.
// `limits` defaults to production values. Tests pass tiny limits so they can hit them quickly.
export function createAuthRouter(db: Db = prisma, limits: AuthLimits = DEFAULT_AUTH_LIMITS) {
  const router = Router();

  // Created once per router, so each limiter keeps its own counters.
  const registerLimiter = createRateLimiter(limits.register);
  const loginLimiter = createRateLimiter(limits.login);

  router.post(
    "/register",
    registerLimiter,
    validate({ body: registerSchema }),
    async (req, res) => {
      const session = await authService.registerParent(req.body as RegisterInput, db);

      setRefreshCookie(res, session);
      res.status(201).json(sessionBody(session));
    },
  );

  router.post("/login", loginLimiter, validate({ body: loginSchema }), async (req, res) => {
    const session = await authService.login(req.body as LoginInput, db);

    setRefreshCookie(res, session);
    res.json(sessionBody(session));
  });

  router.post("/refresh", async (req, res) => {
    const rawToken = readRefreshCookie(req.cookies);

    if (!rawToken) {
      throw unauthorized("Invalid or expired session");
    }

    try {
      const session = await authService.refreshSession(rawToken, db);

      setRefreshCookie(res, session);
      res.json(sessionBody(session));
    } catch (error) {
      // Clear the cookie only when the token itself was refused. If the database was merely
      // unreachable (a 500), the user's session is still fine and should not be thrown away.
      if (error instanceof AppError && error.status === 401) {
        clearRefreshCookie(res);
      }
      throw error;
    }
  });

  router.post("/logout", async (req, res) => {
    await authService.logout(readRefreshCookie(req.cookies), db);

    clearRefreshCookie(res);
    res.status(204).end();
  });

  router.get("/me", authenticate, async (req, res) => {
    const current = req.user;

    if (!current) {
      throw unauthorized();
    }

    res.json({ user: await authService.getCurrentUser(current.id, db) });
  });

  return router;
}

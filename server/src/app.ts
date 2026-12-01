import cookieParser from "cookie-parser";
import express from "express";
import { config } from "./config";
import { errorHandler } from "./middleware/error-handler";
import { notFoundHandler } from "./middleware/not-found";
import { requestLogger } from "./middleware/request-logger";
import { corsMiddleware, securityHeaders } from "./middleware/security";
import { createAuthRouter } from "./routes/auth";
import { createHealthRouter } from "./routes/health";

export function createApp() {
  const app = express();

  app.disable("x-powered-by");
  // In production the API sits behind Render's proxy. Trusting exactly one hop makes req.ip
  // the real visitor's address. Without it, every visitor would share the proxy's IP and
  // one person's failed logins could block everyone. Locally there is no proxy, so it stays off.
  app.set("trust proxy", config.NODE_ENV === "production" ? 1 : false);
  app.use(requestLogger);
  app.use(securityHeaders());
  app.use(corsMiddleware([config.CLIENT_URL]));
  app.use(express.json());
  app.use(cookieParser());

  app.use("/api/health", createHealthRouter());
  app.use("/api/auth", createAuthRouter());

  // These two MUST stay last: unmatched routes fall into the 404 handler,
  // and any error thrown anywhere above lands in the error handler.
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

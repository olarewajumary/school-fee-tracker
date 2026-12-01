import cookieParser from "cookie-parser";
import express from "express";
import { config } from "./config";
import { errorHandler } from "./middleware/error-handler";
import { notFoundHandler } from "./middleware/not-found";
import { requestLogger } from "./middleware/request-logger";
import { corsMiddleware, securityHeaders } from "./middleware/security";
import { createAuthRouter } from "./routes/auth";
import { createHealthRouter } from "./routes/health";
import { createUsersRouter } from "./routes/users";

export function createApp() {
  const app = express();

  app.disable("x-powered-by");

  app.set("trust proxy", config.NODE_ENV === "production" ? 1 : false);
  app.use(requestLogger);
  app.use(securityHeaders());
  app.use(corsMiddleware([config.CLIENT_URL]));
  app.use(express.json());
  app.use(cookieParser());

  app.use("/api/health", createHealthRouter());
  app.use("/api/auth", createAuthRouter());
  app.use("/api/users", createUsersRouter());

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler, type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import { rateLimit } from "express-rate-limit";
import router from "./routes";
import { logger } from "./lib/logger";
import { readAllowedOrigins } from "./lib/production-config";

const app: Express = express();

const allowedOrigins = readAllowedOrigins(process.env);
const isHealthCheck = (path: string) =>
  ["/api/health", "/api/health/ready", "/api/health/live"].includes(path);

// Nginx forwards from loopback and overwrites client-supplied forwarding headers.
app.set("trust proxy", "loopback");
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );
  if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
  next();
});

app.use(
  pinoHttp({
    logger,
    genReqId: (_req, res) => {
      const requestId = randomUUID();
      res.setHeader("X-Request-Id", requestId);
      return requestId;
    },
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin) {
        callback(null, true);
        return;
      }
      callback(null, allowedOrigins.includes(origin));
    },
  }),
);
app.use((req, res, next) => {
  if (req.app.locals.draining && !isHealthCheck(req.path)) {
    res.setHeader("Connection", "close");
    res.status(503).json({ error: "Service unavailable" });
    return;
  }
  next();
});
app.use("/api/studio", express.json({ limit: "16mb" }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use((req, _res, next) => {
  req.setTimeout(30_000);
  next();
});

// Supplier callbacks often arrive in bursts from a shared address.
app.use(
  "/api/receipts",
  rateLimit({
    windowMs: 60000,
    max: 1200,
    standardHeaders: true,
    legacyHeaders: false,
  }),
);
app.use(
  "/api/v1",
  rateLimit({
    windowMs: 60_000,
    max: 1200,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Integration request limit exceeded" },
  }),
);
app.use(
  rateLimit({
    skip: (req) =>
      isHealthCheck(req.path) ||
      req.path.startsWith("/api/v1/") ||
      req.path.startsWith("/api/receipts/"),
    windowMs: 15 * 60 * 1000,
    max: 200,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests, please try again later." },
  }),
);

app.use("/api", router);

const handleError: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (error.type === "entity.too.large") {
    res.status(413).json({ error: "Request body is too large" });
    return;
  }
  if (error.type === "entity.parse.failed") {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  // Avoid serializing errors that may include SQL parameters or request data.
  req.log.error("Request failed");
  res.status(500).json({ error: "Internal server error" });
};
app.use(handleError);

export default app;

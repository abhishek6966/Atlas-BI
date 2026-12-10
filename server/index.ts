import "dotenv/config";
import { prepareStorage, syncDatabase } from "./storage/prepare";

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}

async function main() {
await prepareStorage();

const express = (await import("express")).default;
const { createServer } = await import("node:http");
const { registerRoutes } = await import("./routes");
const { limits } = await import("./config");
const { sessionMiddleware } = await import("./security/session");
const { rateLimit } = await import("./security/rate");

const app = express();
const httpServer = createServer(app);

app.set("trust proxy", 1);
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  next();
});
app.use(sessionMiddleware);
app.use(
  express.json({
    limit: "2mb",
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }),
);
app.use(express.urlencoded({ extended: false, limit: "2mb" }));

function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
  console.log(`${formattedTime} [${source}] ${message}`);
}

app.use((req, res, next) => {
  const start = Date.now();
  const reqPath = req.path;
  let capturedJsonResponse: Record<string, any> | undefined = undefined;
  const originalResJson = res.json;
  res.json = function (bodyJson, ...args) {
    capturedJsonResponse = bodyJson;
    return originalResJson.apply(res, [bodyJson, ...args]);
  };
  res.on("finish", () => {
    const duration = Date.now() - start;
    if (reqPath.startsWith("/api")) {
      let logLine = `${req.method} ${reqPath} ${res.statusCode} in ${duration}ms`;
      if (capturedJsonResponse) logLine += ` :: ${JSON.stringify(capturedJsonResponse).slice(0, 160)}`;
      log(logLine);
    }
  });
  next();
});

app.use("/api", (req, res, next) => {
  try {
    rateLimit(`api:${(req as { ownerId?: string }).ownerId || req.ip}`, limits().apiPerMinute, 60_000);
    next();
  } catch (e: any) {
    res.status(e.status || 429).json({ message: e.message });
  }
});

await registerRoutes(httpServer, app);

app.use((err: any, _req: any, res: any, next: any) => {
  const status = err.status || err.statusCode || 500;
  const message = err.message || "Internal Server Error";
  console.error("Internal Server Error:", err);
  if (res.headersSent) return next(err);
  return res.status(status).json({ message });
});

if (process.env.NODE_ENV === "production") {
  const { serveStatic } = await import("./static");
  serveStatic(app);
} else {
  const { setupVite } = await import("./vite");
  await setupVite(httpServer, app);
}

const port = parseInt(process.env.PORT || "5000", 10);
httpServer.listen({ port, host: "0.0.0.0", reusePort: true }, () => {
  log(`serving on port ${port}`);
});

setInterval(() => {
  syncDatabase().catch((e) => console.warn("[atlas] database sync failed:", (e as Error).message));
}, 120_000).unref();

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    syncDatabase()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  });
}
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

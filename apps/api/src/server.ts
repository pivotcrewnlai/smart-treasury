import Fastify from "fastify";
import { config } from "./config.js";
import { pool } from "./db.js";
import { dataRoutes } from "./routes/data.js";
import { linkRoutes } from "./routes/link.js";
import { webhookRoutes } from "./routes/webhooks.js";

const app = Fastify({
  logger: { level: "info", redact: ["req.headers.authorization", "req.headers.cookie", "*.access_token", "*.public_token"] },
  bodyLimit: 1_000_000,
});

app.addHook("onSend", async (_req, reply) => {
  reply.header("Cache-Control", "no-store");
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
});

app.get("/healthz", async () => ({ ok: true }));

// Webhooks live in their own encapsulated scope: raw-body parser + signature auth, no user session.
await app.register(webhookRoutes);
await app.register(async (api) => {
  api.addHook("onRequest", async () => {}); // TODO: add @fastify/cors (allow only the web origin) and @fastify/rate-limit
  await api.register(linkRoutes, { prefix: "/api" });
  await api.register(dataRoutes, { prefix: "/api" });
});

app.addHook("onClose", async () => { await pool.end(); });
await app.listen({ port: config.PORT, host: "0.0.0.0" });

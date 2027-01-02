import Fastify from "fastify";
import { config } from "./config.js";
import { pool } from "./db.js";
import { dataRoutes } from "./routes/data.js";
import { payRoutes } from "./routes/pay.js";
import { payBillRoutes } from "./routes/payBill.js";
import { ebRoutes } from "./routes/eb.js";
import { refreshRoutes } from "./routes/refresh.js";
import { startScheduler } from "./services/scheduler.js";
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

// Plaid SDK errors are axios errors whose config holds request headers (incl. PLAID-SECRET): never log or return them whole.
app.setErrorHandler((err: any, req, reply) => {
  const plaidErr = err?.response?.data;
  if (plaidErr?.error_code) {
    req.log.error({ plaid_error_code: plaidErr.error_code, plaid_error_type: plaidErr.error_type, request_id: plaidErr.request_id }, "plaid call failed");
    return reply.code(502).send({ error: "upstream_error", code: plaidErr.error_code });
  }
  // Enable Banking / bank errors: report the provider's error code (no bank data, no request headers) instead of a blind 500.
  if (err?.name === "EbError") {
    req.log.error({ eb_status: err.status, eb_code: err.code, msg: String(err.message).slice(0, 200) }, "enable banking call failed");
    return reply.code(502).send({ error: "upstream_error", code: err.code ?? "UNKNOWN" });
  }
  // Database errors: log the SQLSTATE and constraint/column only (pg `detail` can contain row values).
  if (typeof err?.code === "string" && /^[0-9A-Z]{5}$/.test(err.code) && (err.severity || err.routine)) {
    req.log.error({ pg_code: err.code, pg_table: err.table, pg_column: err.column, pg_constraint: err.constraint, msg: String(err.message).slice(0, 200) }, "database error");
    return reply.code(500).send({ error: "database_error", code: err.code });
  }
  if (err?.isAxiosError) {
    req.log.error({ code: err.code, status: err.response?.status }, "upstream call failed");
    return reply.code(502).send({ error: "upstream_error" });
  }
  if (err?.name === "ZodError") return reply.code(400).send({ error: "bad_request" });
  req.log.error({ err: { message: err?.message, stack: err?.stack } }, "unhandled error");
  return reply.code(err?.statusCode && err.statusCode < 500 ? err.statusCode : 500).send({ error: "internal_error" });
});

app.get("/healthz", async () => ({ ok: true }));

// Webhooks live in their own encapsulated scope: raw-body parser + signature auth, no user session.
await app.register(webhookRoutes);
await app.register(async (api) => {
  api.addHook("onRequest", async () => {}); // TODO: add @fastify/cors (allow only the web origin) and @fastify/rate-limit
  await api.register(linkRoutes, { prefix: "/api" });
  await api.register(ebRoutes, { prefix: "/api" });
  await api.register(refreshRoutes, { prefix: "/api" });
  await api.register(dataRoutes, { prefix: "/api" });
  await api.register(payRoutes, { prefix: "/api" });
  await api.register(payBillRoutes, { prefix: "/api" });
});

app.addHook("onClose", async () => { await pool.end(); });
await app.listen({ port: config.PORT, host: config.HOST });
startScheduler();

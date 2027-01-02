import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

// Load <repo>/.env if present. Variables already set in the shell win, so CI/cloud settings still override.
const envFile = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const schema = z.object({
  // Plaid is optional: leave PLAID_CLIENT_ID empty to run with Enable Banking only (EU banks).
  PLAID_CLIENT_ID: z.string().default(""),
  PLAID_SECRET: z.string().default(""),
  PLAID_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
  PLAID_WEBHOOK_URL: z.string().default(""),
  // Enable Banking: application id + RSA private key (PEM, or the same PEM base64-encoded for env vars).
  ENABLE_BANKING_APP_ID: z.string().default(""),
  ENABLE_BANKING_PRIVATE_KEY: z.string().default(""),
  // Must be whitelisted in the Enable Banking application; the bank sends the user back here with ?code&state.
  ENABLE_BANKING_REDIRECT_URL: z.string().default(""),
  PLAID_REDIRECT_URI: z.string().optional(),
  DATABASE_URL: z.string().min(1),
  TOKEN_ENC_KEYS: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  PORT: z.coerce.number().default(8080),
  // Everything is reported in one currency. Transactions in other currencies are converted with the ECB rate of their booking date.
  BASE_CURRENCY: z.string().length(3).transform((s) => s.toUpperCase()).default("EUR"),
  // Frankfurter: free, open-source wrapper around the ECB reference rates (no key needed).
  FX_API_URL: z.string().default("https://api.frankfurter.dev/v1"),
  // Loopback by default: this API holds real bank data and must not be reachable from the LAN. Set HOST=0.0.0.0 only behind a deployment that needs it.
  // Unattended Enable Banking syncs: many banks allow ~4 a day when you are not online, so never go below 6 hours apart unless you know your banks' limits.
  EB_BACKGROUND_INTERVAL_HOURS: z.coerce.number().min(1).default(6),
  ENABLE_SCHEDULER: z.enum(["true", "false"]).default("true"),
  // Address sent to the bank as "the person using the app" on refreshes you trigger. Leave empty to use the address the API sees (127.0.0.1 locally);
  // set your public IP if a bank rejects loopback addresses.
  EB_PSU_IP: z.string().default(""),
  // Master switch for anything that can start a payment. Off unless you set it to "true".
  PAYMENTS_ENABLED: z.enum(["true", "false"]).default("false"),
  // bunq draft payments (a draft still needs your accept in the bunq app). The key lives only in your local .env, never in chat or the cloud.
  // Sandbox keys start with "sandbox_". A real-account key is refused unless BUNQ_ENV=production AND BUNQ_ALLOW_PRODUCTION=true.
  BUNQ_API_KEY: z.string().default(""),
  BUNQ_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
  BUNQ_ALLOW_PRODUCTION: z.enum(["true", "false"]).default("false"),
  BUNQ_MONETARY_ACCOUNT_ID: z.string().regex(/^\d*$/).default(""),
  // Tests only: point the client at a local mock. Only loopback addresses are accepted.
  BUNQ_API_BASE: z.string().default(""),
  HOST: z.string().default("127.0.0.1"),
});

export const config = schema.parse(process.env);
export const plaidEnabled = !!(config.PLAID_CLIENT_ID && config.PLAID_SECRET);
export const enableBankingEnabled = !!(config.ENABLE_BANKING_APP_ID && config.ENABLE_BANKING_PRIVATE_KEY && config.ENABLE_BANKING_REDIRECT_URL);

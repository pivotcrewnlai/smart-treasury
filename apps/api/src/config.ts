import { z } from "zod";

const schema = z.object({
  PLAID_CLIENT_ID: z.string().min(1),
  PLAID_SECRET: z.string().min(1),
  PLAID_ENV: z.enum(["sandbox", "production"]).default("sandbox"),
  PLAID_WEBHOOK_URL: z.string().url(),
  PLAID_REDIRECT_URI: z.string().optional(),
  DATABASE_URL: z.string().min(1),
  TOKEN_ENC_KEYS: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  PORT: z.coerce.number().default(8080),
});

export const config = schema.parse(process.env);

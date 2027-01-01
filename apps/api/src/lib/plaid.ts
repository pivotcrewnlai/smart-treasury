import { Configuration, PlaidApi, PlaidEnvironments } from "plaid";
import { config } from "../config.js";

export const plaid = new PlaidApi(
  new Configuration({
    basePath: PlaidEnvironments[config.PLAID_ENV],
    baseOptions: { headers: { "PLAID-CLIENT-ID": config.PLAID_CLIENT_ID, "PLAID-SECRET": config.PLAID_SECRET } },
  }),
);

/** Extract Plaid's error_code from an axios error so callers can branch on it. */
export function plaidErrorCode(e: unknown): string | undefined {
  return (e as { response?: { data?: { error_code?: string } } })?.response?.data?.error_code;
}

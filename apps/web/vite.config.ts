import { existsSync, readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Optional local HTTPS (needed for Enable Banking redirects): put mkcert files in ./certs, see docs/EU_BANKS.md.
const key = "../../certs/localhost-key.pem", cert = "../../certs/localhost.pem";
const https = existsSync(key) && existsSync(cert) ? { key: readFileSync(key), cert: readFileSync(cert) } : undefined;
export default defineConfig({ plugins: [react()], server: { https, proxy: { "/api": "http://127.0.0.1:8080" } } });

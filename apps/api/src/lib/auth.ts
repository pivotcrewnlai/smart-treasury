import type { FastifyReply, FastifyRequest } from "fastify";
import { jwtVerify } from "jose";
import { config } from "../config.js";

const secret = new TextEncoder().encode(config.JWT_SECRET);

declare module "fastify" {
  interface FastifyRequest { userId: string }
}

// Scaffold auth: HS256 bearer JWT with `sub` = users.id.
// Swap for your IdP (Clerk/Auth0/Supabase) before real use; keep the `userId` contract.
export async function requireUser(req: FastifyRequest, reply: FastifyReply) {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer ")) return reply.code(401).send({ error: "unauthorized" });
  try {
    const { payload } = await jwtVerify(h.slice(7), secret, { algorithms: ["HS256"] });
    if (!payload.sub) throw new Error("no sub");
    req.userId = payload.sub;
  } catch {
    return reply.code(401).send({ error: "unauthorized" });
  }
}

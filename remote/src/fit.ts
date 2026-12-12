// Every request from Jira carries a Forge Invocation Token (FIT): a JWT signed by Atlassian, addressed to this app.
// Nothing is served until it checks out. The app system token, when the manifest asks for one, rides along in its own
// header and is what lets us write back to the site that called (comments on the work item).
import type { User } from "@a2a-js/sdk/server";
import type { NextFunction, Request, Response } from "express";
import * as jose from "jose";

const JWKS = jose.createRemoteJWKSet(new URL("https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json"));

export type Invocation = {
  apiBaseUrl: string;      // the calling site's API, e.g. https://api.atlassian.com/ex/jira/<cloudId>
  installationId: string;  // one per site the app is installed on
  systemToken?: string;
  claims: jose.JWTPayload;
};

export class ForgeUser implements User {
  constructor(readonly invocation: Invocation) {}
  get isAuthenticated() { return true; }
  get userName() { return String(this.invocation.claims.sub ?? "forge"); }
}

export function requireFit(appId: string) {
  const audience = `ari:cloud:ecosystem::app/${appId}`;
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? "";
    if (!header.startsWith("Bearer ")) return res.status(401).json({ error: "Missing Forge Invocation Token" });
    try {
      const { payload } = await jose.jwtVerify(header.slice(7), JWKS, {
        algorithms: ["RS256"], audience, issuer: "forge/invocation-token",
      });
      const app = (payload.app ?? {}) as Record<string, unknown>;
      const system = req.headers["x-forge-oauth-system"];
      (req as Request & { invocation: Invocation }).invocation = {
        apiBaseUrl: String(app.apiBaseUrl ?? ""),
        installationId: String(app.installationId ?? ""),
        systemToken: typeof system === "string" ? system : undefined,
        claims: payload,
      };
      next();
    } catch (e) {
      console.warn("FIT rejected:", (e as Error).message);
      res.status(401).json({ error: "Invalid Forge Invocation Token" });
    }
  };
}

export async function forgeUser(req: Request): Promise<User> {
  return new ForgeUser((req as Request & { invocation: Invocation }).invocation);
}

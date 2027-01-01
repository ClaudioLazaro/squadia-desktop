/**
 * Signed session authentication adapter for cloud/self-hosted profiles.
 * Verifies compact HS256 session tokens (base64url header.payload.signature)
 * with constant-time signature checks and returns a TenantContext bound to the
 * token's company/user. Desktop keeps the loopback local session provider.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { AuthenticationProvider, TenantContext } from "../../contracts/src/index.ts";
import type { AuthRequestLike } from "./auth.ts";
import { isCompanyRole, type CompanyRole } from "./permissions.ts";
import type { RuntimeProfileName } from "./index.ts";

export interface SignedSessionAuthOptions {
  secret: string;
  profile: Exclude<RuntimeProfileName, "desktop">;
  issuer?: string;
  audience?: string;
  now?: () => number;
  clockSkewSeconds?: number;
}

export interface SignedSessionClaims {
  sub: string;
  companyId: string;
  exp: number;
  iat?: number;
  nbf?: number;
  iss?: string;
  aud?: string | string[];
  profile?: RuntimeProfileName;
  role?: CompanyRole;
}

function decodeSegment(segment: string): unknown {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function sign(secret: string, signingInput: string): Buffer {
  return createHmac("sha256", secret).update(signingInput).digest();
}

/** Helper used by issuers/tests to mint a compact HS256 session token. */
export function createSignedSessionToken(claims: SignedSessionClaims, secret: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = sign(secret, `${header}.${payload}`).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

export class SignedSessionAuthenticationProvider implements AuthenticationProvider {
  readonly profile: Exclude<RuntimeProfileName, "desktop">;
  readonly #secret: string;
  readonly #issuer?: string;
  readonly #audience?: string;
  readonly #now: () => number;
  readonly #clockSkewMs: number;

  constructor(options: SignedSessionAuthOptions) {
    if (!options.secret || options.secret.length < 16) throw new Error("session_secret_required");
    if (options.profile !== "cloud" && options.profile !== "self-hosted") throw new Error("session_profile_invalid");
    this.#secret = options.secret;
    this.profile = options.profile;
    this.#issuer = options.issuer;
    this.#audience = options.audience;
    this.#now = options.now ?? (() => Date.now());
    this.#clockSkewMs = Math.max(0, options.clockSkewSeconds ?? 0) * 1000;
  }

  async authenticate(request: AuthRequestLike): Promise<TenantContext | null> {
    if (request.profile !== this.profile) return null;
    const token = typeof request.token === "string" ? request.token.trim() : "";
    if (!token) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [headerSegment, payloadSegment, signatureSegment] = parts;
    const header = decodeSegment(headerSegment!) as Record<string, unknown> | null;
    if (!header || header.alg !== "HS256") return null;
    const expected = sign(this.#secret, `${headerSegment}.${payloadSegment}`);
    let provided: Buffer;
    try {
      provided = Buffer.from(signatureSegment!, "base64url");
    } catch {
      return null;
    }
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
    const payload = decodeSegment(payloadSegment!) as Record<string, unknown> | null;
    if (!payload) return null;
    const nowMs = this.#now();
    const nowSeconds = Math.floor(nowMs / 1000);
    const skewSeconds = Math.floor(this.#clockSkewMs / 1000);
    const exp = payload.exp;
    if (typeof exp !== "number" || !Number.isFinite(exp) || exp + skewSeconds <= nowSeconds) return null;
    if (typeof payload.nbf === "number" && Number.isFinite(payload.nbf) && payload.nbf - skewSeconds > nowSeconds) return null;
    if (typeof payload.iat === "number" && Number.isFinite(payload.iat) && payload.iat - skewSeconds > nowSeconds) return null;
    if (this.#issuer !== undefined && payload.iss !== this.#issuer) return null;
    if (this.#audience !== undefined) {
      const audience = payload.aud;
      const matches = typeof audience === "string"
        ? audience === this.#audience
        : Array.isArray(audience) && audience.includes(this.#audience);
      if (!matches) return null;
    }
    if (payload.profile !== undefined && payload.profile !== this.profile) return null;
    const companyId = typeof payload.companyId === "string" ? payload.companyId.trim() : "";
    const userId = typeof payload.sub === "string" ? payload.sub.trim() : "";
    if (!companyId || !userId) return null;
    let role: CompanyRole | undefined;
    if (payload.role !== undefined) {
      if (!isCompanyRole(payload.role)) return null;
      role = payload.role;
    }
    return { companyId, userId, profile: this.profile, ...(role ? { role } : {}) };
  }
}

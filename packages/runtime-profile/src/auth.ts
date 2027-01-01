/**
 * Local desktop authentication adapter: verifies the loopback session token
 * with constant-time comparison and binds the caller to the configured single
 * company. Cloud/self-hosted authentication remains delegated to the server's
 * existing authenticated deployment/session layer.
 */
import { timingSafeEqual } from "node:crypto";
import type { TenantContext } from "../../contracts/src/index.ts";
import type { RuntimeProfileName } from "./index.ts";

export interface LocalSessionAuthOptions {
  sessionToken?: string | null;
  resolveCompanyId: () => Promise<string | null> | string | null;
  userId?: string;
  profile?: RuntimeProfileName;
}

export interface AuthRequestLike {
  token?: string | null;
  profile: RuntimeProfileName;
}

function tokensEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export class LocalSessionAuthenticationProvider {
  #token: string | null;
  #resolveCompanyId: LocalSessionAuthOptions["resolveCompanyId"];
  #userId: string;
  #profile: RuntimeProfileName;

  constructor(options: LocalSessionAuthOptions) {
    this.#token = typeof options.sessionToken === "string" && options.sessionToken.length > 0 ? options.sessionToken : null;
    this.#resolveCompanyId = options.resolveCompanyId;
    this.#userId = options.userId ?? "local-operator";
    this.#profile = options.profile ?? "desktop";
  }

  async authenticate(request: AuthRequestLike): Promise<TenantContext | null> {
    if (request.profile !== "desktop" || request.profile !== this.#profile) return null;
    if (!this.#token || !request.token || !tokensEqual(request.token, this.#token)) return null;
    const companyId = await this.#resolveCompanyId();
    if (!companyId || !companyId.trim()) return null;
    return { companyId, userId: this.#userId, profile: "desktop" };
  }
}

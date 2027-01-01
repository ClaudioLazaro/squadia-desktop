import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SignedSessionAuthenticationProvider,
  createSignedSessionToken,
  type SignedSessionClaims,
} from "../src/session-auth.ts";

const SECRET = "0123456789abcdef-session-secret";
const NOW = Date.parse("2027-01-01T12:00:00.000Z");

function claims(overrides: Partial<SignedSessionClaims> = {}): SignedSessionClaims {
  return {
    sub: "user-1",
    companyId: "company-a",
    exp: Math.floor(NOW / 1000) + 3600,
    iat: Math.floor(NOW / 1000) - 10,
    iss: "https://auth.squadia.test",
    aud: "squadia-api",
    ...overrides,
  };
}

function provider(profile: "cloud" | "self-hosted" = "cloud") {
  return new SignedSessionAuthenticationProvider({
    secret: SECRET,
    profile,
    issuer: "https://auth.squadia.test",
    audience: "squadia-api",
    now: () => NOW,
  });
}

test("signed session provider authenticates valid cloud/self-hosted tokens with tenant binding", async () => {
  const token = createSignedSessionToken(claims(), SECRET);
  assert.deepEqual(await provider("cloud").authenticate({ token, profile: "cloud" }), {
    companyId: "company-a",
    userId: "user-1",
    profile: "cloud",
  });
  assert.deepEqual(await provider("self-hosted").authenticate({
    token: createSignedSessionToken(claims(), SECRET),
    profile: "self-hosted",
  }), { companyId: "company-a", userId: "user-1", profile: "self-hosted" });
  assert.equal(await provider("cloud").authenticate({ token, profile: "desktop" }), null);
  assert.equal(await provider("cloud").authenticate({ token, profile: "self-hosted" }), null);
  assert.equal(await provider("cloud").authenticate({ token: createSignedSessionToken(claims({ profile: "self-hosted" }), SECRET), profile: "cloud" }), null);
});

test("signed session provider rejects expired, future, tampered, wrong-audience or malformed tokens", async () => {
  const auth = provider("cloud");
  const expired = createSignedSessionToken(claims({ exp: Math.floor(NOW / 1000) - 1 }), SECRET);
  assert.equal(await auth.authenticate({ token: expired, profile: "cloud" }), null);
  const notYet = createSignedSessionToken(claims({ nbf: Math.floor(NOW / 1000) + 120 }), SECRET);
  assert.equal(await auth.authenticate({ token: notYet, profile: "cloud" }), null);
  const futureIssued = createSignedSessionToken(claims({ iat: Math.floor(NOW / 1000) + 120 }), SECRET);
  assert.equal(await auth.authenticate({ token: futureIssued, profile: "cloud" }), null);
  const valid = createSignedSessionToken(claims(), SECRET);
  const [header, payload, signature] = valid.split(".");
  const tamperedPayload = Buffer.from(JSON.stringify({ ...claims(), companyId: "company-b" })).toString("base64url");
  assert.equal(await auth.authenticate({ token: `${header}.${tamperedPayload}.${signature}`, profile: "cloud" }), null);
  assert.equal(await auth.authenticate({ token: `${header}.${payload}.${signature!.slice(0, -2)}AA`, profile: "cloud" }), null);
  assert.equal(await auth.authenticate({ token: createSignedSessionToken(claims({ aud: "other-api" }), SECRET), profile: "cloud" }), null);
  assert.equal(await auth.authenticate({ token: createSignedSessionToken(claims({ iss: "evil" }), SECRET), profile: "cloud" }), null);
  assert.equal(await auth.authenticate({ token: createSignedSessionToken(claims({ companyId: "" }), SECRET), profile: "cloud" }), null);
  assert.equal(await auth.authenticate({ token: createSignedSessionToken(claims({ sub: "" }), SECRET), profile: "cloud" }), null);
  const noExp = claims() as unknown as Record<string, unknown>;
  delete noExp.exp;
  assert.equal(await auth.authenticate({ token: createSignedSessionToken(noExp as never, SECRET), profile: "cloud" }), null);
  const noneHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  assert.equal(await auth.authenticate({ token: `${noneHeader}.${payload}.${signature}`, profile: "cloud" }), null);
  assert.equal(await auth.authenticate({ token: "not-a-token", profile: "cloud" }), null);
  assert.equal(await auth.authenticate({ token: null, profile: "cloud" }), null);
  const wrongSecret = createSignedSessionToken(claims(), "another-secret-value-123456");
  assert.equal(await auth.authenticate({ token: wrongSecret, profile: "cloud" }), null);
  // Audience arrays are accepted when they include the configured audience.
  assert.deepEqual(await auth.authenticate({ token: createSignedSessionToken(claims({ aud: ["other", "squadia-api"] }), SECRET), profile: "cloud" }), {
    companyId: "company-a",
    userId: "user-1",
    profile: "cloud",
  });
});

test("signed session provider validates configuration and never leaks its secret", () => {
  assert.throws(() => new SignedSessionAuthenticationProvider({ secret: "short", profile: "cloud" }), /session_secret_required/);
  assert.throws(() => new SignedSessionAuthenticationProvider({ secret: SECRET, profile: "desktop" as never }), /session_profile_invalid/);
  const auth = provider("cloud");
  assert.equal(JSON.stringify(auth).includes(SECRET), false);
});

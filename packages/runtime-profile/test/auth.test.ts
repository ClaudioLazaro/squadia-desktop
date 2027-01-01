import assert from "node:assert/strict";
import { test } from "node:test";
import { LocalSessionAuthenticationProvider } from "../src/auth.ts";

test("local session auth verifies token constant-time and binds desktop company", async () => {
  const provider = new LocalSessionAuthenticationProvider({ sessionToken: "local-secret-token", resolveCompanyId: async () => "company-1" });
  assert.deepEqual(await provider.authenticate({ token: "local-secret-token", profile: "desktop" }), { companyId: "company-1", userId: "local-operator", profile: "desktop" });
  assert.equal(await provider.authenticate({ token: "wrong", profile: "desktop" }), null);
  assert.equal(await provider.authenticate({ token: "local-secret-token", profile: "cloud" }), null);
  assert.equal(await provider.authenticate({ token: "local-secret-token", profile: "self-hosted" }), null);
  assert.equal(await provider.authenticate({ token: null, profile: "desktop" }), null);
  const noToken = new LocalSessionAuthenticationProvider({ sessionToken: "", resolveCompanyId: "company-1" });
  assert.equal(await noToken.authenticate({ token: "", profile: "desktop" }), null);
  const noCompany = new LocalSessionAuthenticationProvider({ sessionToken: "tok", resolveCompanyId: () => null });
  assert.equal(await noCompany.authenticate({ token: "tok", profile: "desktop" }), null);
  const caseDiff = new LocalSessionAuthenticationProvider({ sessionToken: "Local-Secret", resolveCompanyId: "company-1" });
  assert.equal(await caseDiff.authenticate({ token: "local-secret", profile: "desktop" }), null);
  assert.equal(JSON.stringify(provider).includes("local-secret-token"), false);
});

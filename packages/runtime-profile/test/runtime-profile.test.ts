import assert from "node:assert/strict";
import { test } from "node:test";
import { assertTenantAccess, describeRuntimeProfile, resolveRuntimeProfile, validateRuntimeProfile } from "../src/index.ts";

test("resolves profiles explicitly and rejects unknown values", () => {
  assert.equal(resolveRuntimeProfile({}), "desktop");
  assert.equal(resolveRuntimeProfile({ SQUADIA_RUNTIME_PROFILE: "Self-Hosted" }), "self-hosted");
  assert.equal(resolveRuntimeProfile({ SQUADIA_RUNTIME_PROFILE: "cloud" }), "cloud");
  assert.throws(() => resolveRuntimeProfile({ SQUADIA_RUNTIME_PROFILE: "edge" }), /Invalid SQUADIA_RUNTIME_PROFILE/);
});

test("defaults keep shared domain surface and validate clean per profile", () => {
  for (const profile of ["desktop", "self-hosted", "cloud"] as const) {
    const config = describeRuntimeProfile(profile);
    assert.deepEqual(validateRuntimeProfile(config), []);
    assert.equal(config.shared.domain, true);
    assert.equal(config.shared.creativeEngine, true);
  }
});

test("blocks local_trusted and unsafe cloud configurations", () => {
  const unsafe = { ...describeRuntimeProfile("cloud"), authMode: "local_trusted" as const, storage: "filesystem" as const, workers: "local" as const };
  const codes = validateRuntimeProfile(unsafe).map((issue) => issue.code);
  assert.ok(codes.includes("local_trusted_forbidden_in_cloud"));
  assert.ok(validateRuntimeProfile({ ...describeRuntimeProfile("self-hosted"), authMode: "local_trusted" }).some((issue) => issue.code === "local_trusted_forbidden_in_self_hosted"));
  assert.ok(codes.includes("cloud_requires_distributed_workers"));
  assert.ok(codes.includes("cloud_requires_object_storage"));
  assert.throws(() => assertTenantAccess({ profile: "cloud", authMode: "local_trusted", companyId: "c1", userId: "u1" }, "c1"), /local_trusted_forbidden_in_cloud/);
});

test("enforces tenant binding for private operations across profiles", () => {
  assert.doesNotThrow(() => assertTenantAccess({ profile: "desktop", authMode: "local_trusted", companyId: "c1" }, "c1"));
  assert.throws(() => assertTenantAccess({ profile: "desktop", authMode: "local_trusted", companyId: "c1" }, "c2"), /tenant_company_mismatch/);
  assert.throws(() => assertTenantAccess({ profile: "desktop", authMode: "local_trusted", companyId: null }, "c1"), /tenant_context_missing_company/);
  assert.throws(() => assertTenantAccess({ profile: "desktop", authMode: "local_trusted", companyId: "c1" }, null), /tenant_company_required/);
  assert.throws(() => assertTenantAccess({ profile: "cloud", authMode: "session", companyId: "c1" }, "c1"), /cloud_requires_authenticated_user/);
  assert.doesNotThrow(() => assertTenantAccess({ profile: "cloud", authMode: "session", companyId: "c1", userId: "u1" }, "c1"));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSquadiaRuntimeProfile, resolveSquadiaRuntimeProfile } from "../../../paperclip/server/src/services/squadia/runtime-profile.ts";
import { describeRuntimeProfile, resolveRuntimeProfile, validateRuntimeProfile } from "../src/index.ts";

test("shared runtime-profile package and server startup guard agree on security boundaries", () => {
  for (const profile of ["desktop", "self-hosted", "cloud"] as const) {
    for (const env of [{ SQUADIA_RUNTIME_PROFILE: profile }, { SQUADIA_RUNTIME_PROFILE: profile.toUpperCase() }]) {
      assert.equal(resolveRuntimeProfile(env), resolveSquadiaRuntimeProfile(env));
    }
  }
  // Cloud forbids local_trusted and embedded PostgreSQL in both implementations.
  assert.throws(
    () => assertSquadiaRuntimeProfile({ deploymentMode: "local_trusted", databaseMode: "postgres" }, { SQUADIA_RUNTIME_PROFILE: "cloud" }),
    /local_trusted/,
  );
  assert.ok(validateRuntimeProfile({ ...describeRuntimeProfile("cloud"), authMode: "local_trusted" }).some((issue) => issue.code === "local_trusted_forbidden_in_cloud"));
  assert.throws(
    () => assertSquadiaRuntimeProfile({ deploymentMode: "authenticated", databaseMode: "embedded-postgres" }, { SQUADIA_RUNTIME_PROFILE: "cloud" }),
    /external PostgreSQL/,
  );
  // Self-hosted forbids local_trusted in both implementations.
  assert.throws(
    () => assertSquadiaRuntimeProfile({ deploymentMode: "local_trusted", databaseMode: "postgres" }, { SQUADIA_RUNTIME_PROFILE: "self-hosted" }),
    /local_trusted/,
  );
  assert.ok(validateRuntimeProfile({ ...describeRuntimeProfile("self-hosted"), authMode: "local_trusted" }).some((issue) => issue.code === "local_trusted_forbidden_in_self_hosted"));
  // Desktop remains valid with local_trusted.
  assert.equal(assertSquadiaRuntimeProfile({ deploymentMode: "local_trusted" }, { SQUADIA_RUNTIME_PROFILE: "desktop" }), "desktop");
  assert.deepEqual(validateRuntimeProfile(describeRuntimeProfile("desktop")), []);
  // Unknown profile fails early in both.
  assert.throws(() => resolveRuntimeProfile({ SQUADIA_RUNTIME_PROFILE: "bogus" }), /Invalid SQUADIA_RUNTIME_PROFILE/);
  assert.throws(() => resolveSquadiaRuntimeProfile({ SQUADIA_RUNTIME_PROFILE: "bogus" }), /Invalid SQUADIA_RUNTIME_PROFILE/);
});

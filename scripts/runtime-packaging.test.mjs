import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveRuntimePackagingMode } from "./packaging/runtime-packaging.mjs";

test("resolves runtime packaging mode with mirror default and validates values", () => {
  assert.equal(resolveRuntimePackagingMode({}), "mirror");
  assert.equal(resolveRuntimePackagingMode({ SQUADIA_RUNTIME_PACKAGING: "BUNDLE" }), "bundle");
  assert.equal(resolveRuntimePackagingMode({ SQUADIA_RUNTIME_PACKAGING: " mirror " }), "mirror");
  assert.throws(() => resolveRuntimePackagingMode({ SQUADIA_RUNTIME_PACKAGING: "zip" }), /Invalid SQUADIA_RUNTIME_PACKAGING/);
});

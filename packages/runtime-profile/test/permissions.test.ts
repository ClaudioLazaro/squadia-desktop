import assert from "node:assert/strict";
import { test } from "node:test";
import { COMPANY_PERMISSIONS, assertPermission, hasPermission, isCompanyRole, permissionsForRole } from "../src/permissions.ts";

test("role matrix is monotonic and covers owner/admin/operator/viewer", () => {
  assert.equal(isCompanyRole("owner"), true);
  assert.equal(isCompanyRole("root"), false);
  assert.deepEqual(permissionsForRole("owner"), [...COMPANY_PERMISSIONS]);
  assert.equal(hasPermission("admin", "billing.manage"), false);
  assert.equal(hasPermission("admin", "members.manage"), true);
  assert.equal(hasPermission("operator", "settings.manage"), false);
  assert.equal(hasPermission("operator", "approvals.decide"), true);
  assert.equal(hasPermission("viewer", "company.read"), true);
  assert.equal(hasPermission("viewer", "company.write"), false);
  assert.doesNotThrow(() => assertPermission("owner", "billing.manage"));
  assert.doesNotThrow(() => assertPermission("operator", "components.install"));
  assert.throws(() => assertPermission("viewer", "components.install"), /rbac_permission_denied/);
  assert.throws(() => assertPermission("admin", "billing.manage"), /rbac_permission_denied/);
  assert.throws(() => assertPermission("bogus" as never, "company.read"), /rbac_role_invalid/);
  assert.throws(() => assertPermission("owner", "unknown" as never), /rbac_permission_invalid/);
});

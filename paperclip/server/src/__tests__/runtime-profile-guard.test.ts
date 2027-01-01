import { describe, expect, it } from "vitest";
import { assertSquadiaRuntimeProfile, resolveSquadiaRuntimeProfile } from "../services/squadia/runtime-profile.js";

describe("Squadia runtime profile startup guard", () => {
  it("defaults to desktop and rejects unknown profile values", () => {
    expect(resolveSquadiaRuntimeProfile({})).toBe("desktop");
    expect(resolveSquadiaRuntimeProfile({ SQUADIA_RUNTIME_PROFILE: "Cloud" })).toBe("cloud");
    expect(() => resolveSquadiaRuntimeProfile({ SQUADIA_RUNTIME_PROFILE: "edge" })).toThrow(/Invalid SQUADIA_RUNTIME_PROFILE/);
  });

  it("forbids local_trusted in cloud and self-hosted profiles", () => {
    expect(() => assertSquadiaRuntimeProfile({ deploymentMode: "local_trusted" }, { SQUADIA_RUNTIME_PROFILE: "cloud" })).toThrow(/local_trusted mode is forbidden/);
    expect(() => assertSquadiaRuntimeProfile({ deploymentMode: "local_trusted" }, { SQUADIA_RUNTIME_PROFILE: "self-hosted" })).toThrow(/local_trusted mode is not allowed/);
    expect(assertSquadiaRuntimeProfile({ deploymentMode: "local_trusted" }, { SQUADIA_RUNTIME_PROFILE: "desktop" })).toBe("desktop");
  });

  it("requires external PostgreSQL in cloud but allows authenticated deployment", () => {
    expect(() => assertSquadiaRuntimeProfile({ deploymentMode: "authenticated", databaseMode: "embedded-postgres" }, { SQUADIA_RUNTIME_PROFILE: "cloud" })).toThrow(/external PostgreSQL/);
    expect(assertSquadiaRuntimeProfile({ deploymentMode: "authenticated", databaseMode: "postgres" }, { SQUADIA_RUNTIME_PROFILE: "cloud" })).toBe("cloud");
    expect(assertSquadiaRuntimeProfile({ deploymentMode: "authenticated", databaseMode: "embedded-postgres" }, { SQUADIA_RUNTIME_PROFILE: "self-hosted" })).toBe("self-hosted");
  });
});

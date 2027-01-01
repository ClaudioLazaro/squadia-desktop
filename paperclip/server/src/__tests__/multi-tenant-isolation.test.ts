import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { squadiaRoutes } from "../routes/squadia.js";
import { closeAgencyRepositoryHandles } from "../routes/squadia/agency-repository-bridge.js";
import { companySquadiaDataDir } from "../routes/squadia/storage.js";
import { AgencyRepository, SqliteDatabaseProvider } from "@squadia/db-sqlite";
import {
  createServerAuthenticationProvider,
  createServerProfileAdapters,
  describeServerProfileAdapters,
} from "../services/squadia/profile-adapters.js";
import { createSignedSessionToken } from "@squadia/runtime-profile";
import { S3StorageProvider } from "@squadia/runtime-profile";
import { AwsSecretsManagerProvider } from "@squadia/runtime-profile";

const COMPANY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COMPANY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function fakeDb(companyIds: string[]) {
  return {
    select() {
      return {
        from() {
          const rows = companyIds.map((id) => ({ id }));
          return {
            then(resolve: (value: unknown) => unknown) {
              return Promise.resolve(rows).then(resolve);
            },
            where() {
              return { limit: async () => [] };
            },
          };
        },
      };
    },
    execute: async () => [],
  } as any;
}

type ActorRole = "owner" | "admin" | "operator" | "viewer";

function appWithActors(companies: string[]) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const userId = req.get("x-test-user");
    const role = req.get("x-test-role") as ActorRole | undefined;
    const companyIds = (req.get("x-test-companies") ?? companies.join(",")).split(",").filter(Boolean);
    if (userId) {
      (req as any).actor = {
        type: "board",
        source: "session",
        userId,
        companyIds,
        memberships: companyIds.map((companyId) => ({
          companyId,
          status: "active",
          membershipRole: companyId === COMPANY_B && req.get("x-test-role-b") ? req.get("x-test-role-b") : (role ?? "operator"),
        })),
      };
    }
    next();
  });
  app.use("/api/squadia", squadiaRoutes(fakeDb(companies)));
  return app;
}

const AUTH_PREFIX = { "x-test-role": "operator", "x-test-companies": `${COMPANY_A},${COMPANY_B}` };

describe("multi-company isolation under cloud profile", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-multi-tenant-"));
    vi.stubEnv("SQUADIA_DATA_DIR", tmpDir);
    vi.stubEnv("SQUADIA_CONTEXT_DIR", path.join(tmpDir, "context"));
    vi.stubEnv("SQUADIA_RUNTIME_PROFILE", "cloud");
    vi.stubEnv("SQUADIA_RATE_LIMIT_PER_MINUTE", "200");
    vi.stubEnv("SQUADIA_DISABLE_SCHEDULER", "1");
    vi.stubEnv("SQUADIA_DISABLE_PLUGIN_SYNC", "1");
    delete process.env.SQUADIA_SESSION_TOKEN;
    delete process.env.SQUADIA_AGENCY_REPOSITORY;
    closeAgencyRepositoryHandles();
  });

  afterEach(() => {
    closeAgencyRepositoryHandles();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("isolates agency JSON and SQLite repository data per company and enforces RBAC roles", async () => {
    const app = appWithActors([COMPANY_A, COMPANY_B]);
    const ownerA = { ...AUTH_PREFIX, "x-test-user": "user-a", "x-test-role": "owner" };
    const ownerB = { ...AUTH_PREFIX, "x-test-user": "user-b", "x-test-role": "owner" };
    const operatorA = { ...AUTH_PREFIX, "x-test-user": "user-op", "x-test-role": "operator" };
    const viewerA = { ...AUTH_PREFIX, "x-test-user": "user-view", "x-test-role": "viewer" };
    const companyA = { ...ownerA, "x-squadia-company-id": COMPANY_A };
    const companyB = { ...ownerB, "x-squadia-company-id": COMPANY_B };
    const opA = { ...operatorA, "x-squadia-company-id": COMPANY_A };
    const viewA = { ...viewerA, "x-squadia-company-id": COMPANY_A };

    const projectA = await request(app).post("/api/squadia/agency/projects").set(companyA).send({
      name: "Projeto Empresa A", objective: "sales", offer: "Oferta A", audience: "Público A",
      investmentCents: 100000, days: 15,
    }).expect(201);
    const projectAId = projectA.body.project.id;
    const approvalA = await request(app).post("/api/squadia/agency/approvals").set(companyA).send({
      type: "strategy", title: "Aprovar A", resourceType: "project", resourceId: projectAId, conditions: { mode: "plan" },
    }).expect(201);
    await request(app).post("/api/squadia/agency/memory").set(companyA).send({
      kind: "offer", title: "Memória A", content: "Conteúdo exclusivo da empresa A.",
    }).expect(201);
    await request(app).post("/api/squadia/leads").set(companyA).send({ name: "Lead A", email: "a@example.com" }).expect(201);

    // Same API under company B sees none of company A's records.
    const projectsB = await request(app).get("/api/squadia/agency/projects").set(companyB).expect(200);
    expect(projectsB.body.projects).toHaveLength(0);
    await request(app).get(`/api/squadia/agency/projects/${projectAId}`).set(companyB).expect(404);
    const approvalsB = await request(app).get("/api/squadia/agency/approvals").set(companyB).expect(200);
    expect(approvalsB.body.approvals).toHaveLength(0);
    const memoryB = await request(app).get("/api/squadia/agency/memory").set(companyB).expect(200);
    expect(memoryB.body.entries).toHaveLength(0);
    const leadsB = await request(app).get("/api/squadia/leads").set(companyB).expect(200);
    expect(leadsB.body.leads).toHaveLength(0);

    // Each company has its own SQLite mirror; A's rows never appear in B's DB.
    const dirA = companySquadiaDataDir(COMPANY_A, tmpDir);
    const dirB = companySquadiaDataDir(COMPANY_B, tmpDir);
    expect(fs.existsSync(path.join(dirA, "agency-repository.sqlite"))).toBe(true);
    closeAgencyRepositoryHandles();
    if (fs.existsSync(path.join(dirB, "agency-repository.sqlite"))) {
      const providerB = new SqliteDatabaseProvider(path.join(dirB, "agency-repository.sqlite"));
      try {
        const repoB = new AgencyRepository(providerB);
        expect(repoB.listProjects(COMPANY_B)).toHaveLength(0);
        expect(repoB.listLeads(COMPANY_B)).toHaveLength(0);
        expect(repoB.listApprovals(COMPANY_B)).toHaveLength(0);
        expect(repoB.listMemory(COMPANY_B)).toHaveLength(0);
      } finally {
        await providerB.close();
      }
    }

    // Viewer can read but cannot write or decide approvals.
    await request(app).get("/api/squadia/agency/projects").set(viewA).expect(200);
    const viewerWrite = await request(app).post("/api/squadia/agency/projects").set(viewA).send({
      name: "Negado", objective: "sales", offer: "x", audience: "y", investmentCents: 100000, days: 10,
    }).expect(403);
    expect(viewerWrite.body.error).toBeTruthy();
    const viewerDecide = await request(app).post(`/api/squadia/agency/approvals/${approvalA.body.approval.id}/decide`)
      .set(viewA).send({ decision: "approve" }).expect(403);
    expect(viewerDecide.body.error).toBeTruthy();

    // Operator may decide approvals; owner-only administrative data stays scoped.
    await request(app).post(`/api/squadia/agency/approvals/${approvalA.body.approval.id}/decide`).set(opA).send({
      decision: "approve", note: "ok",
    }).expect(200);

    // Actor without membership/access to a company is denied by tenant binding.
    const crossTenant = await request(app).get("/api/squadia/agency/projects")
      .set({ ...ownerA, "x-test-companies": COMPANY_A, "x-squadia-company-id": COMPANY_B })
      .expect(403);
    expect(crossTenant.body.error).toBeTruthy();

    // Cloud profile without any authenticated actor is rejected by tenant context.
    const unauthenticated = await request(app).get("/api/squadia/agency/projects")
      .set({ "x-squadia-company-id": COMPANY_A, "x-test-companies": "" })
      .expect(401);
    expect(unauthenticated.body.code).toBe("cloud_requires_authenticated_user");

    const diag = await request(app).get("/api/squadia/diagnostics").set(companyA).expect(200);
    expect(diag.body.profileAdapters).toMatchObject({ profile: "cloud", storage: "unconfigured", secrets: "unconfigured" });
    expect(diag.body.agencyRepository.mode).toBe("dual");
    expect(diag.body.agencyRepository.counts).toMatchObject({ projects: 1, approvals: 1 });
  });

  it("enforces per-company quotas independently on cloud", async () => {
    vi.stubEnv("SQUADIA_RATE_LIMIT_PER_MINUTE", "2");
    const app = appWithActors([COMPANY_A, COMPANY_B]);
    const headersA = { ...AUTH_PREFIX, "x-test-user": "user-a", "x-squadia-company-id": COMPANY_A };
    const headersB = { ...AUTH_PREFIX, "x-test-user": "user-b", "x-squadia-company-id": COMPANY_B };
    await request(app).get("/api/squadia/state").set(headersA).expect(200);
    await request(app).get("/api/squadia/state").set(headersA).expect(200);
    const limited = await request(app).get("/api/squadia/state").set(headersA).expect(429);
    expect(limited.body.code).toBe("rate_limit_exceeded");
    await request(app).get("/api/squadia/state").set(headersB).expect(200);
  });

  it("wires cloud profile adapters and signed session auth without exposing secrets", async () => {
    const env = {
      SQUADIA_RUNTIME_PROFILE: "cloud",
      SQUADIA_S3_ENDPOINT: "https://s3.sa-east-1.amazonaws.com",
      SQUADIA_S3_BUCKET: "squadia-prod",
      AWS_REGION: "sa-east-1",
      AWS_ACCESS_KEY_ID: "AKIDEXAMPLE",
      AWS_SECRET_ACCESS_KEY: "aws-secret-value",
      SQUADIA_AWS_SECRETS_PREFIX: "squadia/",
      SQUADIA_SESSION_JWT_SECRET: "0123456789abcdef-cloud-session",
      SQUADIA_SESSION_JWT_ISSUER: "https://auth.squadia.test",
      SQUADIA_SESSION_JWT_AUDIENCE: "squadia-api",
    };
    const described = describeServerProfileAdapters(env, tmpDir);
    expect(described).toMatchObject({
      profile: "cloud",
      storage: "s3",
      secrets: "aws_secrets_manager",
      sessionAuth: "signed_session",
      cloudConfigPresent: true,
    });
    expect(JSON.stringify(described)).not.toContain("aws-secret-value");

    const { profile, adapters } = createServerProfileAdapters(env, { storageRoot: tmpDir });
    expect(profile).toBe("cloud");
    expect(adapters.storage).toBeInstanceOf(S3StorageProvider);
    expect(adapters.secrets).toBeInstanceOf(AwsSecretsManagerProvider);
    expect(JSON.stringify(adapters)).not.toContain("aws-secret-value");

    const now = Date.parse("2027-01-01T12:00:00.000Z");
    const auth = createServerAuthenticationProvider(env, { now: () => now });
    expect(auth).not.toBeNull();
    const token = createSignedSessionToken({
      sub: "user-cloud",
      companyId: COMPANY_A,
      exp: Math.floor(now / 1000) + 600,
      iss: "https://auth.squadia.test",
      aud: "squadia-api",
    }, env.SQUADIA_SESSION_JWT_SECRET);
    expect(await auth!.authenticate({ token, profile: "cloud" })).toEqual({
      companyId: COMPANY_A, userId: "user-cloud", profile: "cloud",
    });
    expect(await auth!.authenticate({ token: "invalid", profile: "cloud" })).toBeNull();

    const desktopEnv = { SQUADIA_RUNTIME_PROFILE: "desktop", SQUADIA_SESSION_TOKEN: "local-token" };
    const desktop = createServerProfileAdapters(desktopEnv, { storageRoot: path.join(tmpDir, "local") });
    expect(desktop.profile).toBe("desktop");
    expect(JSON.stringify(describeServerProfileAdapters(desktopEnv, tmpDir))).toContain("local_session");
    const desktopAuth = createServerAuthenticationProvider(desktopEnv, { resolveCompanyId: () => COMPANY_A });
    expect(await desktopAuth!.authenticate({ token: "local-token", profile: "desktop" })).toEqual({
      companyId: COMPANY_A, userId: "local-operator", profile: "desktop",
    });
  });

  it("authenticates cloud requests via signed session token header and binds tenant/role", async () => {
    vi.stubEnv("SQUADIA_SESSION_JWT_SECRET", "0123456789abcdef-cloud-session");
    vi.stubEnv("SQUADIA_SESSION_JWT_ISSUER", "https://auth.squadia.test");
    vi.stubEnv("SQUADIA_SESSION_JWT_AUDIENCE", "squadia-api");
    const app = express();
    app.use(express.json());
    app.use("/api/squadia", squadiaRoutes(fakeDb([COMPANY_A, COMPANY_B])));
    const now = Math.floor(Date.now() / 1000);
    const baseClaims = {
      sub: "user-session",
      companyId: COMPANY_A,
      exp: now + 600,
      iat: now - 5,
      iss: "https://auth.squadia.test",
      aud: "squadia-api",
    };
    const operatorToken = createSignedSessionToken({ ...baseClaims, role: "operator" }, "0123456789abcdef-cloud-session");
    const viewerToken = createSignedSessionToken({ ...baseClaims, role: "viewer" }, "0123456789abcdef-cloud-session");
    const invalidRoleToken = createSignedSessionToken({ ...baseClaims, role: "root" as never }, "0123456789abcdef-cloud-session");

    await request(app).get("/api/squadia/agency/projects")
      .set("x-squadia-session", operatorToken)
      .expect(200);
    const created = await request(app).post("/api/squadia/agency/projects")
      .set("x-squadia-session", operatorToken)
      .send({ name: "Projeto Sessão", objective: "sales", offer: "Oferta", audience: "Público", investmentCents: 100000, days: 10 })
      .expect(201);
    expect(created.body.project.companyId).toBe(COMPANY_A);

    const viewerWrite = await request(app).post("/api/squadia/agency/projects")
      .set("x-squadia-session", viewerToken)
      .send({ name: "Negado", objective: "sales", offer: "Oferta", audience: "Público", investmentCents: 100000, days: 10 })
      .expect(403);
    expect(viewerWrite.body).toMatchObject({ code: "rbac_permission_denied", permission: "company.write", role: "viewer" });

    const mismatch = await request(app).get("/api/squadia/agency/projects")
      .set("x-squadia-session", operatorToken)
      .set("x-squadia-company-id", COMPANY_B)
      .expect(403);
    expect(mismatch.body.code).toBe("tenant_company_mismatch");

    const invalid = await request(app).get("/api/squadia/agency/projects")
      .set("x-squadia-session", "not-a-valid-token")
      .expect(401);
    expect(invalid.body.code).toBe("session_invalid");

    const invalidRole = await request(app).get("/api/squadia/agency/projects")
      .set("x-squadia-session", invalidRoleToken)
      .expect(401);
    expect(invalidRole.body.code).toBe("session_invalid");

    // The project created through the session token is visible in company A only.
    const listA = await request(app).get("/api/squadia/agency/projects")
      .set("x-squadia-session", operatorToken)
      .expect(200);
    expect(listA.body.projects.some((project: { name: string }) => project.name === "Projeto Sessão")).toBe(true);
  });
});

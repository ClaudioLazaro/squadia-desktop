import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { defineAgencyRepositoryContractTests } from "../../contracts/test/agency-repository-contract.ts";
import { PostgresDatabaseProvider } from "../src/index.ts";
import { PostgresAgencyRepository } from "../src/agency-repository.ts";

function findEmbeddedPostgresEntry(): string | null {
  const base = path.resolve(import.meta.dirname, "../../../paperclip/node_modules/.pnpm");
  if (!fs.existsSync(base)) return null;
  const entry = fs.readdirSync(base).find((name) => name.startsWith("embedded-postgres@"));
  if (!entry) return null;
  const candidate = path.join(base, entry, "node_modules", "embedded-postgres", "dist", "index.js");
  return fs.existsSync(candidate) ? candidate : null;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

defineAgencyRepositoryContractTests("PostgreSQL agency repository", async () => {
  if (process.platform === "win32" || (typeof process.getuid === "function" && process.getuid() === 0)) {
    return { repository: {} as never, cleanup: async () => undefined, skip: "embedded-postgres fixture unavailable on this runner" };
  }
  const entry = findEmbeddedPostgresEntry();
  if (!entry) return { repository: {} as never, cleanup: async () => undefined, skip: "embedded-postgres package unavailable" };
  const { default: EmbeddedPostgres } = await import(entry);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-agency-pg-"));
  const port = await freePort();
  const cluster = new EmbeddedPostgres({ databaseDir: path.join(dir, "data"), user: "postgres", password: "postgres", port, persistent: false });
  await cluster.initialise();
  await cluster.start();
  await cluster.createDatabase("squadia_agency");
  const client = cluster.getPgClient("squadia_agency", "127.0.0.1");
  await client.connect();
  const provider = new PostgresDatabaseProvider({ query: (text: string, params?: unknown[]) => client.query(text, params) });
  const repository = await PostgresAgencyRepository.open(provider);
  return {
    repository,
    cleanup: async () => {
      await provider.close().catch(() => undefined);
      await client.end().catch(() => undefined);
      await cluster.stop().catch(() => undefined);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
});

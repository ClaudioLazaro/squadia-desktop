import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineAgencyRepositoryContractTests } from "../../contracts/test/agency-repository-contract.ts";
import { SqliteDatabaseProvider } from "../src/index.ts";
import { AgencyRepository } from "../src/agency-repository.ts";

defineAgencyRepositoryContractTests("SQLite agency repository", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squadia-agency-contract-"));
  const provider = new SqliteDatabaseProvider(path.join(dir, "agency.db"));
  return {
    repository: new AgencyRepository(provider) as never,
    cleanup: async () => {
      await provider.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
});

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, expect } from "vitest";
import { parseMigration, trackingSchema, writeMigration } from "../../runtime/internal/index.ts";
import { useCliProject } from "./cli-project.test-helper.ts";
import { main } from "./main.ts";
import type { Driver } from "../../runtime/ports/index.ts";

export const tracking: ReturnType<typeof trackingSchema> = trackingSchema("eject_tracking");
export const first: Awaited<ReturnType<typeof writeMigration>> = await writeMigration(
  "000001-first.sql",
  undefined,
  "select 1;",
);
export const second: Awaited<ReturnType<typeof writeMigration>> = await writeMigration(
  "000002-second.sql",
  first.hash,
  "select 2;",
);

type EjectProject = {
  readonly cli: ReturnType<typeof useCliProject>;
  readonly source: () => string;
  readonly destination: () => string;
  readonly config: () => string;
  readonly writeConfig: (dbUrl: string) => Promise<void>;
  readonly args: (dir?: string) => string[];
  readonly refusal: (code?: string, dir?: string) => Promise<string>;
  readonly recordApplied: (count: 1 | 2) => Promise<void>;
};

export function useEjectProject(driver: Driver, url: string): EjectProject {
  const cli = useCliProject();
  const source = (): string => join(cli.dir, "source");
  const destination = (): string => join(cli.dir, "dbmate");
  const config = (): string => join(cli.dir, "smonndb.config.ts");

  async function writeConfig(dbUrl: string) {
    await writeFile(
      config(),
      `export default { definition: "./unused.ts", migrations: "./source", trackingSchema: "eject_tracking", url: ${JSON.stringify(dbUrl)} };`,
    );
  }

  beforeEach(async () => {
    await driver.execute(
      "drop schema if exists eject_tracking cascade; drop table if exists public.schema_migrations",
    );
    await mkdir(source());
    await writeFile(join(source(), first.filename), first.content);
    await writeFile(join(source(), second.filename), second.content);
    await writeConfig(url);
  });

  function args(dir = destination()): string[] {
    return ["eject", "dbmate", "--dbmate-dir", dir, "--config", config(), "--json"];
  }

  async function refusal(code = "failed", dir = destination()): Promise<string> {
    expect(await main([...args(dir), "--dry-run"])).toBe(1);
    expect(cli.stdout.trimEnd()).not.toContain("\n");
    const document: unknown = JSON.parse(cli.stdout);
    expect(document).toStrictEqual({
      command: "eject",
      ok: false,
      error: { code, message: expect.any(String) as unknown },
    });
    expect(cli.stderr).toBe("");
    return failureMessage(document);
  }

  async function recordApplied(count: 1 | 2): Promise<void> {
    await tracking.ensureMigrationsTable(driver);
    await tracking.recordMigration(driver, parseMigration(first));
    if (count === 2) await tracking.recordMigration(driver, parseMigration(second));
  }

  return { cli, source, destination, config, writeConfig, args, refusal, recordApplied };
}

function failureMessage(document: unknown): string {
  assert.ok(typeof document === "object" && document !== null && "error" in document);
  assert.ok(
    typeof document.error === "object" && document.error !== null && "message" in document.error,
  );
  assert.ok(typeof document.error.message === "string");
  return document.error.message;
}

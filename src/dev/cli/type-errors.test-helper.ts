import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { repo } from "./packed-package.test-helper.ts";

/** The first line of each error tsc reports on `source`, without its file and position. */
export async function typeErrors(source: string): Promise<string[]> {
  return (await typeDiagnostics(source)).map(({ message }) => message);
}

type Diagnostic = { message: string; details: string };

export async function typeDiagnostics(source: string): Promise<Diagnostic[]> {
  const dir = await mkdtemp(join(tmpdir(), "type-errors-"));
  try {
    await writeFile(join(dir, "fixture.ts"), source);
    await writeFile(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "nodenext",
          strict: true,
          exactOptionalPropertyTypes: true,
          noEmit: true,
          allowImportingTsExtensions: true,
          skipLibCheck: true,
          typeRoots: [join(repo, "node_modules/@types")],
          types: ["node"],
        },
        files: ["fixture.ts"],
      }),
    );
    // Only pretty output includes the property that supplied an expected type.
    const { stdout, error } = spawnSync(join(repo, "node_modules/.bin/tsc"), ["--pretty", "true"], {
      cwd: dir,
      encoding: "utf8",
    });
    if (error !== undefined) throw error;
    return stripVTControlCharacters(stdout)
      .split(/^fixture\.ts:\d+:\d+ - /mu)
      .slice(1)
      .map((block) => {
        const [message = "", ...details] = block.split(/\r?\n/u);
        return { message, details: details.join("\n") };
      });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

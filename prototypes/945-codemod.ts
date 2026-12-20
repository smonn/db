import { parseArgs } from "node:util";

const usage =
  "smonndb codemod <import|eject> dbmate [--config <path>] [--dbmate-dir <path>] [--dry-run] [--json]";
const args = process.argv.slice(2);
const endOfFlags = args.indexOf("--");
const flags = endOfFlags === -1 ? args : args.slice(0, endOfFlags);
const json = flags.some((arg) => arg === "--json" || arg.startsWith("--json="));
const fixture = process.env.CODEMOD_FIXTURE;

function emit(document: Record<string, unknown>, exitCode: number) {
  if (json) {
    console.log(JSON.stringify(document));
  } else if (exitCode === 0) {
    console.log(JSON.stringify(document, null, 2));
  } else {
    console.error(document.error);
    if (exitCode === 2) console.error(usage);
  }
  process.exitCode = exitCode;
}

function commandFrom([group, direction]: readonly string[]) {
  return group === "codemod" && (direction === "import" || direction === "eject")
    ? direction
    : null;
}

function run() {
  let command = commandFrom(args);
  if (args.includes("--help")) {
    if (json) emit({ command, ok: true, usage }, 0);
    else console.log(usage);
    return;
  }

  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        config: { type: "string", default: "smonndb.config.ts" },
        "dbmate-dir": { type: "string", default: "db/migrations" },
        "dry-run": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
      },
    });
  } catch (error) {
    emit({ command, ok: false, error: { code: "usage", message: String(error) } }, 2);
    return;
  }

  command = commandFrom(parsed.positionals);
  const [, , tool, ...extra] = parsed.positionals;
  if (!command || tool !== "dbmate" || extra.length) {
    const message =
      !command || tool === undefined
        ? usage
        : tool !== "dbmate"
          ? `Unsupported tool: ${tool}`
          : `Unexpected argument: ${extra[0]}`;
    emit({ command, ok: false, error: { code: "usage", message } }, 2);
    return;
  }

  const refusals = new Map([
    ["current", ["failed", "Current migration exists on disk or is recorded in the database"]],
    ["chain", ["chain_broken", "Committed migration chain is broken"]],
    ["mismatch", ["failed", "Applied rows do not match the ordered source files"]],
    ["collision", ["failed", "Destination already contains a different migration"]],
  ]);
  if (fixture) {
    const refusal = refusals.get(fixture);
    if (refusal === undefined) {
      emit(
        { command, ok: false, error: { code: "usage", message: `Unknown fixture: ${fixture}` } },
        2,
      );
      return;
    }
    const [code, message] = refusal;
    emit({ command, ok: false, error: { code, message } }, 1);
    return;
  }

  const importing = command === "import";
  const dbmateFiles = importing
    ? ["20260201120000_users.sql", "20260202120000_email.sql"]
    : ["000001-users.sql", "000002-email.sql"];
  const smonnFiles = ["000001-users.sql", "000002-email.sql"];
  const destination = importing ? "migrations (from config)" : parsed.values["dbmate-dir"];
  const dryRun = parsed.values["dry-run"];
  emit(
    {
      command,
      ok: true,
      prototype: true,
      dryRun,
      config: parsed.values.config,
      source: importing ? parsed.values["dbmate-dir"] : "migrations (from config)",
      destination,
      files: (importing ? smonnFiles : dbmateFiles).map((file, index) => ({
        source: (importing ? dbmateFiles : smonnFiles)[index],
        file,
        applied: index === 0,
      })),
      bookkeeping: {
        table: importing ? "smonn_db.migrations" : "schema_migrations",
        backfill: importing ? [1] : ["000001"],
      },
      losses: importing
        ? [
            "Non-empty down section in 20260201120000_users.sql",
            "Renumbered versions",
            "Original applied time unavailable",
          ]
        : ["dbmate does not enforce the source hash chain", "Original applied time unavailable"],
      writes: dryRun ? "none" : "simulated only",
    },
    0,
  );
}

run();

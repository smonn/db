import { migrationSqlTokens } from "../../runtime/internal/index.ts";

type Effect = "unrelated" | "check slot" | "unknown";
export type ReplayContext = {
  readonly ddl: boolean;
  readonly updates: boolean;
  readonly publicPath: boolean;
};

// Accept whole statements only. A SELECT can call a function, and a DO body can take
// a different branch on Dev even when every tracked column survives in the Shadow.
function effect(statement: string, context: ReplayContext): Effect {
  if (/^select \d(?: \d)*$/u.test(statement)) return "unrelated";
  if (/^update \w+(?: \. \w+)? set \w+ = (?:\w+|'\w*'|\$\$\w*\$\$)$/u.test(statement))
    return context.updates ? "unknown" : "unrelated";
  if (
    /^(?:set transaction read (?:write|only)|reset default_transaction_read_only)$/u.test(statement)
  )
    return "unrelated";
  return context.ddl ? "unknown" : ddlEffect(statement, context.publicPath);
}

function ddlEffect(statement: string, publicPath: boolean): Effect {
  if (/^create table \w+(?: \. \w+)? \( \w+ text(?: , \w+ text)* \)$/u.test(statement))
    return "unrelated";
  const alter = /^alter table \w+( \. \w+)? (.+)$/u.exec(statement);
  if (alter === null || (!publicPath && alter[1] === undefined)) return "unknown";
  return changes(alter[2]!);
}

function changes(actions: string): Effect {
  if (/^rename (?:column \w+ )?to \w+$/u.test(actions)) return "unrelated";
  if (/^add column \w+ (?:text|integer)$/u.test(actions)) return "unrelated";
  if (/^drop column \w+(?: , add column \w+ (?:text|integer))?$/u.test(actions))
    return "check slot";
  return "unknown";
}

function* statements(sql: string): Generator<string> {
  const words: string[] = [];
  for (const token of migrationSqlTokens(sql)) {
    if (/^(?:[ \t-\r]|--|\/\*)/u.test(token)) continue;
    if (token === ";") {
      yield words.join(" ");
      words.length = 0;
    } else {
      words.push(token.startsWith('"') ? "quoted" : token.toLowerCase());
    }
  }
  if (words.length > 0) yield words.join(" ");
}

export function replayEffect(sql: string, context: ReplayContext): Effect {
  const effects = new Set(
    Array.from(statements(sql))
      .filter(Boolean)
      .map((statement) => effect(statement, context)),
  );
  if (effects.has("unknown")) return "unknown";
  return effects.has("check slot") ? "check slot" : "unrelated";
}

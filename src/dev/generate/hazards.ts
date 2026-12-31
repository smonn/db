import { migrationSqlTokens } from "../../runtime/internal/index.ts";

const HAZARD = /^-- hazard: (\S+)\s*$/u;
const HAZARD_LOOKING = /--\s*hazard\s*:/iu;

export type HazardLine = { readonly kind: string; readonly statement: string };
export type HazardStatement = { readonly kinds: readonly string[]; readonly statement: string };
type StrayHazardComment = { readonly line: number; readonly text: string };
type Scan = { readonly statements: HazardStatement[]; readonly strays: StrayHazardComment[] };

type ScanState = Scan & {
  kinds: string[];
  kindLines: StrayHazardComment[];
  statement: string[];
};

type SqlLine = { text: string; lastCode?: string; comment?: string };

function appendToken(line: SqlLine, token: string, part: string): void {
  line.text += part;
  if (token.startsWith("--")) line.comment = token;
  else if (!token.startsWith("/*") && part.trim() !== "") line.lastCode = token;
}

function* sqlLines(sql: string): Generator<SqlLine> {
  let line: SqlLine = { text: "" };
  for (const text of migrationSqlTokens(sql.replaceAll("\r\n", "\n"))) {
    for (const [index, part] of text.split("\n").entries()) {
      if (index > 0) {
        yield line;
        line = { text: "" };
      }
      appendToken(line, text, part);
    }
  }
  yield line;
}

function flush(state: ScanState): void {
  if (state.kinds.length > 0) {
    state.statements.push({ kinds: state.kinds, statement: state.statement.join(" ") });
  }
  state.kinds = [];
  state.kindLines = [];
  state.statement = [];
}

function scanLine(state: ScanState, line: SqlLine, lineNumber: number): void {
  const kind = state.statement.length === 0 ? hazardKind(line) : undefined;
  if (kind !== undefined) {
    state.kinds.push(kind);
    state.kindLines.push({ line: lineNumber, text: line.text });
    return;
  }
  if (HAZARD_LOOKING.test(line.text)) state.strays.push({ line: lineNumber, text: line.text });
  if (line.lastCode === undefined) return;
  state.statement.push(line.text.trim());
  if (line.lastCode === ";") flush(state);
}

function hazardKind(line: SqlLine): string | undefined {
  return line.comment === line.text ? HAZARD.exec(line.text)?.[1] : undefined;
}

function finishScan(state: ScanState): void {
  if (state.statement.length > 0) {
    flush(state);
    return;
  }
  state.strays.push(...state.kindLines);
  state.strays.sort((x, y) => x.line - y.line);
}

/** Keep each statement separate even when its SQL repeats. An unpaired Hazard line blocks commit. */
export function scanHazards(sql: string): Scan {
  const state: ScanState = {
    statements: [],
    strays: [],
    kinds: [],
    kindLines: [],
    statement: [],
  };
  let lineNumber = 0;
  for (const line of sqlLines(sql)) {
    lineNumber += 1;
    scanLine(state, line, lineNumber);
  }
  finishScan(state);
  return { statements: state.statements, strays: state.strays };
}

/**
 * The Hazards a Current migration's body declares: each `-- hazard: <kind>` comment (architecture
 * "Hazards") pairs with the statement under it, which runs from its first line of code to the
 * line whose code ends in `;`. A trailing `--` comment doesn't count toward that end.
 */
export function hazardsIn(sql: string): HazardLine[] {
  return scanHazards(sql).statements.flatMap(({ kinds, statement }) =>
    kinds.map((kind) => ({ kind, statement })),
  );
}

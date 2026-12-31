import { HAZARD_KINDS, type HazardKind } from "../diff/index.ts";
import { scanHazards, type HazardStatement } from "./hazards.ts";

/** `commit` found Hazard kinds in `current.sql` that `--accept` doesn't name. */
export class HazardNotAcceptedError extends Error {
  readonly kinds: readonly HazardKind[];

  constructor(message: string, kinds: readonly HazardKind[]) {
    super(message);
    this.kinds = kinds;
  }
}

function isKnown(kind: string): kind is HazardKind {
  return HAZARD_KINDS.some((known) => known === kind);
}

/**
 * Only known kinds can go in the suggested `--accept` flag (ADR-0015). A stray comment or
 * unknown kind still blocks commit even when the caller accepts every known kind.
 */
export function hazardRefusalError(
  content: string,
  accepted: readonly string[],
  currentPath: string,
): Error | undefined {
  const { statements, strays } = scanHazards(content);
  const lines = strays.map(
    ({ line, text }) =>
      `${currentPath}:${line} looks like a Hazard comment but isn't one: ${JSON.stringify(text)}; use "-- hazard: <kind>" above a statement or delete the line`,
  );
  const { missing, unknown, details } = groupHazards(statements, accepted);
  if (missing.size > 0) {
    lines.push(`${currentPath} has Hazards that --accept doesn't name:`, ...details);
  }
  for (const kind of unknown) {
    lines.push(
      `unknown Hazard kind ${JSON.stringify(kind)} in ${currentPath}; fix or delete the comment`,
    );
  }
  if (lines.length === 0) return undefined;
  if (missing.size === 0) return new Error(lines.join("\n"));
  const flag = new Set([...accepted, ...missing]);
  lines.push(`to commit anyway, pass --accept ${[...flag].join(",")}`);
  return new HazardNotAcceptedError(lines.join("\n"), [...missing]);
}

function groupHazards(statements: readonly HazardStatement[], accepted: readonly string[]) {
  const missing = new Set<HazardKind>();
  const unknown = new Set<string>();
  const details: string[] = [];
  for (const { kinds, statement } of statements) {
    const needed = missingKinds(kinds, accepted, unknown);
    if (needed.length === 0) continue;
    details.push(`  ${needed.join(", ")}: ${statement}`);
    for (const kind of needed) missing.add(kind);
  }
  return { missing, unknown, details };
}

function missingKinds(
  kinds: readonly string[],
  accepted: readonly string[],
  unknown: Set<string>,
): HazardKind[] {
  const missing = new Set<HazardKind>();
  for (const kind of kinds) {
    if (!isKnown(kind)) unknown.add(kind);
    else if (!accepted.includes(kind)) missing.add(kind);
  }
  return [...missing];
}

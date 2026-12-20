import { plan } from "./core.ts";
import type { DbmateMigration, Migration, Plan } from "./core.ts";

type ReplayStep = Omit<Migration, "applied">;
type DbmateFile = Omit<DbmateMigration, "applied">;

export type Format = {
  decode(source: readonly DbmateFile[]): { history: readonly ReplayStep[]; losses: readonly string[] };
  encode(history: readonly ReplayStep[]): readonly DbmateFile[];
};

export const dbmate: Format = {
  decode(source) {
    return {
      history: source.map(({ down: _down, ...file }) => file),
      losses: source.flatMap(({ name, down }) => down ? [`Discarded down section in ${name}`] : []),
    };
  },
  encode(history) {
    return history.map(({ name, ...file }, index) => ({ name: `2026010101010${index + 1}-${name.split("-")[1]}`, ...file, down: "" }));
  },
};

export function importHistory(format: Pick<Format, "decode">, source: readonly DbmateMigration[]): Plan {
  const applied = new Set(source.filter((file) => file.applied).map((file) => file.name));
  const { history, losses } = format.decode(source.map(({ applied: _applied, ...file }) => file));
  const files = history.map(({ name, ...file }, index) => ({
    name: `${index + 1}-${name.split("-")[1]}`,
    ...file,
    applied: applied.has(name),
  }));
  return plan(files, losses);
}

export function ejectHistory(format: Pick<Format, "encode">, source: readonly Migration[]): Plan {
  const history = source.map(({ applied: _applied, ...file }) => file);
  const files = format.encode(history).map(({ down: _down, ...file }, index) => ({
    ...file,
    applied: source[index]!.applied,
  }));
  return plan(files, ["Destination does not enforce the source hash chain"]);
}

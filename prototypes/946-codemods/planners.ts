import { plan } from "./core.ts";
import type { DbmateMigration, Migration, Plan } from "./core.ts";

export type ImportPlanner = (source: readonly DbmateMigration[]) => Plan;
export type EjectPlanner = (source: readonly Migration[]) => Plan;

export const importDbmate: ImportPlanner = (source) => {
  const files = source.map(({ name, down: _down, ...file }, index) => ({ name: `${index + 1}-${name.split("-")[1]}`, ...file }));
  return plan(files, source.flatMap(({ name, down }) => down ? [`Discarded down section in ${name}`] : []));
};

export const ejectDbmate: EjectPlanner = (source) => {
  const files = source.map(({ name, ...file }, index) => ({ name: `2026010101010${index + 1}-${name.split("-")[1]}`, ...file }));
  return plan(files, ["Destination does not enforce the source hash chain"]);
};

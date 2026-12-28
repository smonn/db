import { keyAt } from "../catalog/index.ts";
import type { HandlingTable } from "./handling.ts";
import type { Plan, TypeFact } from "./plan.ts";
import type { FactOf } from "./statements.ts";
import type { Action } from "./steps.ts";

type DomainCheck = FactOf<"domain check">;

/** A type a table replaces moves aside first, and drops last, once no column uses it. */
function dropped(type: TypeFact, plan: Plan): Action[] {
  const fate = plan.types.get(keyAt(type.parent, type.name));
  if (fate?.fate === "replaced") {
    return [
      { kind: "rename replaced type", fact: type, aside: fate.aside },
      { kind: "drop replaced type", fact: type, aside: fate.aside },
    ];
  }
  return [
    type.kind === "enum" ? { kind: "drop enum", fact: type } : { kind: "drop domain", fact: type },
  ];
}

/** The handling of the types a schema holds beside its tables. */
export const TYPE_HANDLING: HandlingTable<TypeFact | DomainCheck> = {
  enum: {
    // Postgres refuses to drop a schema that holds a type, so the type drops on its own.
    parentDropCovers: false,
    drop: dropped,
    parentCreateCovers: false,
    create: (fact) => [{ kind: "create enum", fact }],
    replacedOnChange: false,
    // An added label is one statement. Postgres can't drop or move one, so a removed or moved
    // label swaps the type, and `column.alter` retypes each column that uses it.
    alter: (before, after, plan) => {
      const swap = plan.types.get(keyAt(before.parent, before.name));
      if (swap?.fate === "swapped") {
        return [
          { kind: "rename enum aside", fact: before, swap },
          { kind: "create enum", fact: after },
          { kind: "drop enum aside", fact: before, swap },
        ];
      }
      return after.payload.labels
        .filter((label) => !before.payload.labels.includes(label))
        .map((label) => ({ kind: "add enum value", fact: after, before, label }));
    },
    columnsNamed: () => [],
  },
  domain: {
    parentDropCovers: false,
    drop: dropped,
    parentCreateCovers: false,
    create: (fact) => [{ kind: "create domain", fact }],
    replacedOnChange: false,
    // No ALTER DOMAIN changes the base, so this skips a changed one, which `refusalsOf` refuses.
    alter: (before, after) => {
      const actions: Action[] = [];
      if (before.payload.default !== after.payload.default) {
        actions.push({ kind: "alter domain default", fact: after });
      }
      if (before.payload.notNull !== after.payload.notNull) {
        actions.push({ kind: "alter domain not null", fact: after });
      }
      return actions;
    },
    columnsNamed: () => [],
  },
  // A changed check drops and adds again, since no ALTER DOMAIN changes one.
  "domain check": {
    parentDropCovers: true,
    drop: (fact) => [{ kind: "drop domain check", fact }],
    parentCreateCovers: true,
    create: (fact) => [{ kind: "add domain check", fact }],
    replacedOnChange: true,
    alter: () => [],
    columnsNamed: () => [],
  },
};

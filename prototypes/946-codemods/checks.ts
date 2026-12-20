import { dbmateHistory } from "./core.ts";
import type { Equal, Expect, ExpectedPlan } from "./expected.ts";
import { dbmate, ejectHistory, importHistory } from "./format.ts";
import { ejectDbmate, importDbmate } from "./planners.ts";

type ImportPlanner = Expect<Equal<ReturnType<typeof importDbmate>, ExpectedPlan>>;
type EjectPlanner = Expect<Equal<ReturnType<typeof ejectDbmate>, ExpectedPlan>>;
type ImportFormat = Expect<Equal<ReturnType<typeof importHistory>, ExpectedPlan>>;
type EjectFormat = Expect<Equal<ReturnType<typeof ejectHistory>, ExpectedPlan>>;

const committed = importDbmate(dbmateHistory).files;

// @ts-expect-error Import needs the tool-specific down section.
importDbmate(committed);
// @ts-expect-error Import needs the tool-specific down section.
importHistory(dbmate, committed);

const ejectOnly = { encode: dbmate.encode };
ejectHistory(ejectOnly, committed);
// @ts-expect-error An eject-only tool has no decoder.
importHistory(ejectOnly, dbmateHistory);

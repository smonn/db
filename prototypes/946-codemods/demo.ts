import assert from "node:assert/strict";
import { dbmateHistory } from "./core.ts";
import { dbmate, ejectHistory, importHistory } from "./format.ts";
import { ejectDbmate, importDbmate } from "./planners.ts";

const imported = importDbmate(dbmateHistory);
const ejected = ejectDbmate(imported.files);
const formatImport = importHistory(dbmate, dbmateHistory);
const formatEject = ejectHistory(dbmate, formatImport.files);

const results = { planners: { imported, ejected }, format: { imported: formatImport, ejected: formatEject } };
const selected = process.argv[2] === "planners" ? results.planners : process.argv[2] === "format" ? results.format : results;
console.log(JSON.stringify(selected, null, 2));
assert.deepEqual(formatImport, imported);
assert.deepEqual(formatEject, ejected);
assert.equal(imported.files[1]?.transactional, false);
assert.equal(ejected.files[1]?.transactional, false);
assert.deepEqual(imported.appliedKeys, ["1"]);
assert.deepEqual(ejected.appliedKeys, ["20260101010101"]);

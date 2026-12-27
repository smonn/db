import plugin from "./lint-plugin.ts";
import { tester } from "./rule-tester.test-helper.ts";

tester.run("temp-folder-cleanup", plugin.rules["temp-folder-cleanup"], {
  valid: [
    'import { mkdtempSync, rmSync } from "node:fs";',
    'import { mkdtemp, rm } from "node:fs/promises";',
    'import { mkdtempSync } from "node:fs";\nimport { rm } from "node:fs/promises";',
    'import { rmSync } from "node:fs";\nimport { mkdtemp } from "node:fs/promises";',
    'import { readFileSync } from "node:fs";',
    'import { mkdtempSync } from "./temp.ts";',
    'import fs, * as all from "node:fs";',
  ],
  invalid: [
    {
      code: 'import { mkdtempSync, writeFileSync } from "node:fs";',
      errors: [{ message: /Delete the temp folder/u }],
    },
    {
      code: 'import { mkdtemp, rmdir } from "node:fs/promises";',
      errors: 1,
    },
    {
      code: 'import { mkdtempSync } from "fs";\nimport { mkdtemp } from "fs/promises";',
      errors: 2,
    },
    {
      code: 'import { mkdtempSync as makeFolder } from "node:fs";',
      errors: 1,
    },
    {
      code: 'import { mkdtempSync } from "node:fs";\nimport { rmSync } from "./temp.ts";',
      errors: 1,
    },
  ],
});

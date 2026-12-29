import { join } from "node:path";
import { defineDatabase } from "../../runtime/definition/index.ts";
import { readDefinition, type DefinitionTables } from "../catalog/index.ts";
import type { Project } from "./project.ts";

export type ProjectOverrides = Partial<Omit<Project, "loadDefinition">> & {
  /** What the Definition file holds, by default an empty `public` schema. */
  readonly loads?: DefinitionTables;
};

/** The project of a config file in `folder`, without the files. */
export function projectIn(
  folder: string,
  url: string,
  { loads = defineDatabase({ public: {} }), ...overrides }: ProjectOverrides = {},
): Project {
  return {
    definition: "./definition.ts",
    migrations: "./migrations",
    url,
    migrationsFolder: join(folder, "migrations"),
    trackingSchema: "smonn_db",
    configPath: "smonndb.config.ts",
    definitionFile: join(folder, "definition.ts"),
    loadDefinition: () => Promise.resolve(readDefinition(loads)),
    ...overrides,
  };
}

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { main, parsePort, projectName } from "./test-db.ts";
import { docker, fail, listing, ok, timedOut } from "./test-db.test-helper.ts";

vi.mock("node:child_process", async (importOriginal) =>
  (await import("./test-db.test-helper.ts")).routeSpawn(
    await importOriginal<typeof import("node:child_process")>(),
  ),
);

const noProjects = ok("[]");

function calls(): string[] {
  return docker.mock.calls.map(([command, args]) => [command, ...args].join(" "));
}

describe("projectName", () => {
  test("prefixes the worktree's directory name", () => {
    expect(projectName("/code/smonn-db/.claude/worktrees/rustling-weaving-thompson")).toBe(
      "smonndb-rustling-weaving-thompson",
    );
  });

  test("lowercases and replaces characters compose rejects", () => {
    expect(projectName("/code/My Repo.v2")).toBe("smonndb-my-repo-v2");
  });
});

describe("parsePort", () => {
  test("reads the host port from compose's address", () => {
    expect(parsePort("0.0.0.0:32768\n")).toBe(32768);
  });

  test("reads an IPv6 address", () => {
    expect(parsePort("[::]:32769\n")).toBe(32769);
  });

  test("allows trailing whitespace but not trailing text", () => {
    expect(parsePort("0.0.0.0:32768 \t\r\n")).toBe(32768);
    expect(parsePort("0.0.0.0:32768 and more")).toBeUndefined();
    expect(parsePort("0.0.0.0:3276x")).toBeUndefined();
  });

  test("reads only the first line", () => {
    expect(parsePort("0.0.0.0:1\n[::]:2\n")).toBe(1);
    expect(parsePort("no port\n0.0.0.0:2\n")).toBeUndefined();
  });

  test("returns undefined for output without a port", () => {
    expect(parsePort("")).toBeUndefined();
  });
});

describe("compose.yaml", () => {
  const compose = readFileSync(new URL("../compose.yaml", import.meta.url), "utf8");

  test("disables fsync and full-page writes for the disposable database", () => {
    expect(compose).toMatch(
      /^\s+command: \["postgres", "-c", "fsync=off", "-c", "full_page_writes=off"\]$/mu,
    );
  });

  test("checks readiness over TCP, which the image's init server doesn't listen on (#169)", () => {
    expect(compose).toMatch(
      /^\s+test: \["CMD", "pg_isready", "-h", "127\.0\.0\.1", "-U", "postgres"\]$/mu,
    );
  });
});

describe("main", () => {
  let root: string;
  let name: string;
  const envFile = (): string => join(root, ".env.test");

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "test-db-")));
    name = projectName(root);
    docker.mockReset();
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  test("starts compose on a Docker-assigned port and writes .env.test", () => {
    docker
      .mockReturnValueOnce(noProjects)
      .mockReturnValueOnce(fail('service "postgres" is not running'))
      .mockReturnValueOnce(ok())
      .mockReturnValueOnce(ok("0.0.0.0:32768\n"));

    main([], root);

    expect(calls()).toEqual([
      "docker compose ls --all --format json",
      `docker compose -p ${name} port postgres 5432`,
      `docker compose -p ${name} up -d --wait`,
      `docker compose -p ${name} port postgres 5432`,
    ]);
    expect(docker.mock.calls[2]?.[2].cwd).toBe(root);
    expect(docker.mock.calls[2]?.[2].encoding).toBe("utf8");
    expect(console.log).toHaveBeenCalledWith(
      `Started container ${name}-postgres-1 on port 32768; wrote .env.test`,
    );
    expect(docker.mock.calls[2]?.[2].env?.["POSTGRES_PORT"]).toBe("0");
    expect(readFileSync(envFile(), "utf8")).toBe(
      "DATABASE_URL=postgres://postgres:postgres@localhost:32768/postgres\n",
    );
  });

  test("reuses a running server's port without recreating it", () => {
    docker.mockReturnValueOnce(noProjects).mockReturnValueOnce(ok("0.0.0.0:32770\n"));

    main(["start"], root);

    expect(calls()).toEqual([
      "docker compose ls --all --format json",
      `docker compose -p ${name} port postgres 5432`,
    ]);
    expect(readFileSync(envFile(), "utf8")).toContain("localhost:32770/");
    expect(console.log).toHaveBeenCalledWith(
      `Reused running container ${name}-postgres-1 on port 32770; wrote .env.test`,
    );
  });

  test("throws with compose's output when up fails", () => {
    docker
      .mockReturnValueOnce(noProjects)
      .mockReturnValueOnce(fail("not running"))
      .mockReturnValueOnce(fail("no daemon \n"));

    expect(() => {
      main([], root);
    }).toThrow(new Error(`docker compose -p ${name} up -d --wait failed:\nno daemon`));
    expect(existsSync(envFile())).toBe(false);
  });

  test("throws when the server has no port after starting", () => {
    docker
      .mockReturnValueOnce(noProjects)
      .mockReturnValueOnce(fail("not running"))
      .mockReturnValueOnce(ok())
      .mockReturnValueOnce(fail("not running"));

    expect(() => {
      main([], root);
    }).toThrow(`${name} started but publishes no port for 5432`);
  });

  test("stop takes the project down and removes .env.test", () => {
    writeFileSync(envFile(), "DATABASE_URL=x\n");
    docker.mockReturnValueOnce(ok());

    main(["stop"], root);

    expect(calls()).toEqual([`docker compose -p ${name} down --volumes`]);
    expect(existsSync(envFile())).toBe(false);
    expect(console.log).toHaveBeenCalledWith(`Stopped ${name} and removed .env.test`);
  });

  test("stop works when .env.test is already gone", () => {
    docker.mockReturnValueOnce(ok());

    expect(() => {
      main(["stop"], root);
    }).not.toThrow();
  });

  test("works on the repo root when given no root", () => {
    docker
      .mockReturnValueOnce(noProjects)
      .mockReturnValueOnce(fail("not running"))
      .mockReturnValueOnce(fail("no daemon"));
    const repo = fileURLToPath(new URL("..", import.meta.url));

    expect(() => {
      main([]);
    }).toThrow(`docker compose -p ${projectName(repo)} up -d --wait failed`);
    expect(docker.mock.calls[1]?.[2].cwd).toBe(repo);
  });

  test("stop throws with compose's output when down fails", () => {
    docker.mockReturnValueOnce(fail("no daemon"));

    expect(() => {
      main(["stop"], root);
    }).toThrow(/down failed:\nno daemon/u);
  });

  describe("timeouts", () => {
    test("gives `up` ten minutes, for a first image pull, and every other call two", () => {
      docker
        .mockReturnValueOnce(noProjects)
        .mockReturnValueOnce(fail("not running"))
        .mockReturnValueOnce(ok())
        .mockReturnValueOnce(ok("0.0.0.0:32768\n"));

      main([], root);

      expect(docker.mock.calls.map(([, , options]) => options.timeout)).toEqual([
        120_000, 120_000, 600_000, 120_000,
      ]);
      expect(docker.mock.calls[2]?.[2].killSignal).toBe("SIGKILL");
    });

    test("names the `up` command and its output so far, and writes no .env.test", () => {
      docker
        .mockReturnValueOnce(noProjects)
        .mockReturnValueOnce(fail("not running"))
        .mockReturnValueOnce(timedOut("Container x  Starting\n", "pulling layer\n"));

      expect(() => {
        main([], root);
      }).toThrow(
        new Error(
          `docker compose -p ${name} up -d --wait timed out after 600s:\nContainer x  Starting\npulling layer`,
        ),
      );
      expect(existsSync(envFile())).toBe(false);
    });

    test("says when a timed-out command printed nothing", () => {
      docker.mockReturnValueOnce(timedOut());

      expect(() => {
        main([], root);
      }).toThrow(
        new Error("docker compose ls --all --format json timed out after 120s:\n(no output)"),
      );
    });

    test("fails the port lookup and stop the same way", () => {
      docker.mockReturnValueOnce(noProjects).mockReturnValueOnce(timedOut("hung"));
      expect(() => {
        main([], root);
      }).toThrow(`docker compose -p ${name} port postgres 5432 timed out after 120s:\nhung`);

      docker.mockReset().mockReturnValueOnce(timedOut("hung"));
      expect(() => {
        main(["stop"], root);
      }).toThrow(`docker compose -p ${name} down --volumes timed out after 120s:\nhung`);
    });

    test("fails when removing an orphaned project times out", () => {
      docker
        .mockReturnValueOnce(
          listing({ name: "smonndb-gone", files: [join(root, "gone", "compose.yaml")] }),
        )
        .mockReturnValueOnce(timedOut());

      expect(() => {
        main([], root);
      }).toThrow("docker compose -p smonndb-gone down --volumes timed out after 120s");
    });
  });

  test("rejects an unknown command by name", () => {
    expect(() => {
      main(["restart"], root);
    }).toThrow('Unknown arguments "restart". Usage: node scripts/test-db.ts [start|stop]');
    expect(docker).not.toHaveBeenCalled();
  });

  test("rejects arguments after the command", () => {
    expect(() => {
      main(["stop", "--volumes"], root);
    }).toThrow('Unknown arguments "stop --volumes". Usage: node scripts/test-db.ts [start|stop]');
    expect(docker).not.toHaveBeenCalled();
  });
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import webpack from "webpack";
import loader, { rule } from "../src/webpack.ts";
import { closeSessions, ROOT } from "./helpers.ts";

const SQL = "select id, email from users where id = :id";

/** A project on a SQLite file holding `users` as `columns` declares it, and its one query. */
function project(columns: string): { root: string; migrate(columns: string): void } {
  const root = mkdtempSync(join(tmpdir(), "reylo-webpack-"));
  writeFileSync(join(root, "package.json"), "{}");
  writeFileSync(join(root, ".reylo.yaml"), 'direct_url: "file:./app.db"\n');
  writeFileSync(join(root, "q.sql"), SQL);
  const migrate = (to: string) => {
    const db = new DatabaseSync(join(root, "app.db"));
    db.exec(`drop table if exists users; create table users (${to})`);
    db.close();
  };
  migrate(columns);
  return { root, migrate };
}

/** The loader run as webpack runs it: the module's code, and what it told the host about caching. */
function run(root: string, host: { cacheable?: true } = { cacheable: true }): Promise<{ code: string; cacheable: boolean[] }> {
  const cacheable: boolean[] = [];
  return new Promise((done, fail) =>
    loader.call(
      {
        resourcePath: join(root, "q.sql"),
        addDependency() {},
        ...(host.cacheable ? { cacheable: (flag: boolean) => void cacheable.push(flag) } : {}),
        async: () => (error, code) => (error ? fail(error) : done({ code: code!, cacheable })),
      },
      SQL,
    ),
  );
}

// webpack keeps a loader's result while the files it depends on are unchanged, on disk across
// builds where its cache is. A migration changes no such file, so a kept module would decode the
// new schema's rows by the old one's columns.
test("reylo/webpack lets no host keep its module, so a build after a migration has the new schema's columns", async () => {
  const { root, migrate } = project("id text primary key, email integer");
  try {
    const before = await run(root);
    assert.deepEqual(before.cacheable, [false]);
    assert.match(before.code, /\[\["id","text"\],\["email","int"\]\]/);
    // A session trusts the schema it read for a few seconds: the next build is another process.
    await closeSessions();
    migrate("id integer primary key, email text not null");
    assert.match((await run(root)).code, /\[\["id","int"\],\["email","text"\]\]/);
    // A host with no cache to turn off, as a loader runner may be, still gets its module.
    assert.match((await run(root, {})).code, /\[\["id","int"\],\["email","text"\]\]/);
  } finally {
    await closeSessions();
  }
});

test("reylo/webpack fills reylo's placeholder with the project's migrations, which rebuild it as they change, and passes any other file of its name", async () => {
  const root = mkdtempSync(join(tmpdir(), "reylo-webpack-migrations-"));
  writeFileSync(join(root, "package.json"), "{}");
  writeFileSync(join(root, ".reylo.yaml"), 'direct_url: "file:./app.db"\n');
  mkdirSync(join(root, "reylo", "migrations"), { recursive: true });
  writeFileSync(join(root, "reylo", "migrations", "20261105120000_users.sql"), "create table users (id integer primary key);\n");
  const load = (resourcePath: string, source: string) => {
    const files: string[] = [];
    const dirs: string[] = [];
    const warnings: string[] = [];
    return new Promise<{ code: string; files: string[]; dirs: string[]; warnings: string[] }>((done, fail) =>
      loader.call(
        {
          resourcePath,
          rootContext: root,
          addDependency: (file: string) => void files.push(file),
          addContextDependency: (dir: string) => void dirs.push(dir),
          emitWarning: (warning: Error) => void warnings.push(warning.message),
          async: () => (error, code) => (error ? fail(error) : done({ code: code!, files, dirs, warnings })),
        },
        source,
      ),
    );
  };
  const placeholder = join(import.meta.dirname, "..", "src", "embedded-migrations.ts");
  // Another copy of reylo, as pnpm makes one for each set of its optional peers, is filled too.
  const copy = join(root, "node_modules", "reylo");
  mkdirSync(join(copy, "src"), { recursive: true });
  const version = (JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string }).version;
  writeFileSync(join(copy, "package.json"), JSON.stringify({ name: "reylo", version }));
  writeFileSync(join(copy, "src", "embedded-migrations.js"), "export const embedded = undefined;\n");
  assert.match((await load(join(copy, "src", "embedded-migrations.js"), "export const embedded = undefined;\n")).code, /20261105120000_users\.sql/);
  // A copy at another version reads its migrations at run time, as its module's shape may differ.
  const other = join(root, "node_modules", "other", "node_modules", "reylo");
  mkdirSync(join(other, "src"), { recursive: true });
  writeFileSync(join(other, "package.json"), JSON.stringify({ name: "reylo", version: "0.0.1" }));
  writeFileSync(join(other, "src", "embedded-migrations.js"), "export const embedded = undefined;\n");
  assert.equal((await load(join(other, "src", "embedded-migrations.js"), "export const embedded = undefined;\n")).code, "export const embedded = undefined;\n");
  const filled = await load(placeholder, readFileSync(placeholder, "utf8"));
  assert.match(filled.code, /20261105120000_users\.sql/);
  assert.match(filled.code, /create table users \(id integer primary key\);/);
  assert.deepEqual(filled.dirs, [join(root, "reylo", "migrations")]);
  assert.ok(filled.files.includes(join(root, "reylo", "reylo.lock")));
  // A project's own file of that name is no placeholder.
  const own = join(root, "embedded-migrations.js");
  writeFileSync(own, "export const mine = 1;\n");
  assert.equal((await load(own, "export const mine = 1;\n")).code, "export const mine = 1;\n");
  // A project whose migrations can't be read builds, and gives migrate the error to throw.
  rmSync(join(root, "reylo", "migrations"), { recursive: true });
  writeFileSync(join(root, "reylo", "migrations"), "");
  const unreadable = await load(placeholder, readFileSync(placeholder, "utf8"));
  assert.match(unreadable.code, /^export const embedded = \{"error":"Reylo can't read the project's migrations: /);
  // The build says so, and rebuilds once the project changes.
  assert.match(unreadable.warnings.join("\n"), /^Reylo can't read the project's migrations: /);
  assert.ok(unreadable.dirs.includes(join(root, "reylo")) || unreadable.files.includes(join(root, "reylo")));
});

/** A production bundle of `migrate`, built with `rule()`, from the checkout's own modules. */
function productionBuild(root: string): Promise<void> {
  const strip = join(root, "strip.mjs");
  writeFileSync(strip, 'import { stripTypeScriptTypes } from "node:module";\nexport default function strip(source) {\n  return stripTypeScriptTypes(source, { mode: "strip" });\n}\n');
  writeFileSync(join(root, "package.json"), '{ "type": "module" }\n');
  writeFileSync(join(root, ".reylo.yaml"), 'direct_url: "file:./app.db"\n');
  writeFileSync(
    join(root, "server.js"),
    'import { migrate } from "reylo";\nconst sql = Object.assign(async () => [], { unsafe: async () => [], reserve: async () => sql, begin: async () => undefined });\ntry {\n  await migrate(sql);\n  console.log("migrate finished");\n} catch (error) {\n  console.error(error instanceof Error ? error.message : error);\n}\n',
  );
  mkdirSync(join(root, "node_modules"), { recursive: true });
  if (!existsSync(join(root, "node_modules", "reylo"))) symlinkSync(ROOT, join(root, "node_modules", "reylo"));
  const { test: matches, use } = rule();
  return new Promise((done, fail) => {
    webpack(
      {
        mode: "production",
        context: root,
        target: "node24",
        entry: "./server.js",
        output: { filename: "server.mjs", module: true, path: join(root, "dist"), clean: true },
        resolve: { extensions: [".ts", ".js", ".mjs"] },
        module: { rules: [{ test: matches, use }, { test: /\.ts$/, use: strip }] },
      },
      (error, stats) => {
        if (error) return fail(error);
        if (stats?.hasErrors()) return fail(new Error(stats.toString({ colors: false, errorDetails: true })));
        done();
      },
    );
  });
}

// webpack inlines `export const files = undefined`, which a project with no migrations directory gets, and evaluating `"error" in` that import then fails the production build.
test("a production webpack build of migrate succeeds when the project has no migrations directory, and migrate still reports that", async () => {
  const root = mkdtempSync(join(tmpdir(), "reylo-webpack-no-migrations-"));
  try {
    await productionBuild(root);
    const ran = spawnSync(process.execPath, [join(root, "dist", "server.mjs")], { cwd: root, encoding: "utf8" });
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stderr, new RegExp(`^reylo: no migrations directory in the project at ${root}: start the app in the project's directory, with its migrations beside it\\n$`));
    mkdirSync(join(root, "reylo"));
    await productionBuild(root);
    const again = spawnSync(process.execPath, [join(root, "dist", "server.mjs")], { cwd: root, encoding: "utf8" });
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stderr, /no migrations directory in the project/);
    writeFileSync(join(root, "reylo", "migrations"), "");
    await productionBuild(root);
    const refused = spawnSync(process.execPath, [join(root, "dist", "server.mjs")], { cwd: root, encoding: "utf8" });
    assert.equal(refused.status, 0, refused.stderr);
    assert.match(refused.stderr, /^reylo: Reylo can't read the project's migrations: /);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rule() sends .sql files and reylo's placeholder, in the package and in a checkout, through the loader, and nothing else", () => {
  const { test: matches, use } = rule();
  assert.equal(use, "reylo/webpack");
  for (const path of ["/app/q.sql", "/app/node_modules/reylo/src/embedded-migrations.js", "/repo/src/embedded-migrations.ts"]) assert.ok(matches.test(path), path);
  for (const path of ["/app/q.sql.ts", "/app/main.ts", "/app/embedded-migrations.mjs", "/app/old-embedded-migrations.js"]) assert.ok(!matches.test(path), path);
});

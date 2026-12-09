import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineQuery } from "../src/index.ts";
import { handWritten, ROOT } from "./helpers.ts";

// A statement with no parameters takes none: a params value with a key in it, which the call used
// to ignore and answer every row for, is refused by the type and at run time, on every path that
// takes the parameters.

const refused = (e: Error) => e instanceof TypeError && e.message === 'select 1 as n: This statement takes no parameters; got "id". Leave them out.';

test("a query with no parameters refuses a params object with a key, on run, runSync, try, trySync, with and bind", async () => {
  const db = new DatabaseSync(":memory:");
  const none = defineQuery<Record<string, never>, { n: number }, "one", "sqlite">({ dialect: "sqlite", ...handWritten("select 1 as n", "sqlite"), cardinality: "one", source: "select 1 as n" });
  assert.deepEqual({ ...none.runSync(db) }, { n: 1 });
  assert.deepEqual({ ...none.runSync(db, {}) }, { n: 1 });
  assert.deepEqual({ ...none.runSync(db, undefined) }, { n: 1 });
  assert.deepEqual({ ...(await none.run(db)) }, { n: 1 });
  assert.deepEqual({ ...(await none.run(db, {})) }, { n: 1 });
  assert.deepEqual({ ...(await none.run(db, undefined, {})) }, { n: 1 });
  assert.deepEqual({ ...(await none.with(db)()) }, { n: 1 });
  assert.deepEqual(await none.try(db, {}), { value: { n: 1 } });
  assert.deepEqual(none.trySync(db), { value: { n: 1 } });

  // @ts-expect-error a query with no parameters takes no key
  assert.throws(() => none.runSync(db, { id: 1 }), refused);
  // @ts-expect-error a query with no parameters takes no key
  await assert.rejects(none.run(db, { id: 1 }), refused);
  // @ts-expect-error a query with no parameters takes no key
  await assert.rejects(none.try(db, { id: 1 }), refused);
  // @ts-expect-error a query with no parameters takes no key
  assert.throws(() => none.trySync(db, { id: 1 }), refused);
  // @ts-expect-error a query with no parameters takes no key
  await assert.rejects(none.with(db)({ id: 1 }), refused);
  // @ts-expect-error a query with no parameters takes no key
  none.bind({ id: 1 });
  // @ts-expect-error a query with no parameters takes no number
  await assert.rejects(none.run(db, 1), /takes none: leave them out/);
  // @ts-expect-error a query with no parameters takes no string
  await assert.rejects(none.run(db, "x"), /takes none: leave them out/);
  // Every key is named, and the statement never runs.
  await assert.rejects(none.run(db, { id: 1, name: "ada" } as never), { message: 'select 1 as n: This statement takes no parameters; got "id", "name". Leave them out.' });
  db.close();
});

test("SQLite: the type check refuses a params value on a query with no parameters, and takes none, {} and undefined", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "reylo-no-params-")));
  writeFileSync(join(root, "package.json"), `{ "type": "module" }`);
  writeFileSync(join(root, ".env"), "DATABASE_URL=file:./app.db\n");
  mkdirSync(join(root, "node_modules"));
  symlinkSync(ROOT, join(root, "node_modules", "reylo"));
  const db = new DatabaseSync(join(root, "app.db"));
  db.exec("create table users (id integer primary key, name text not null)");
  db.close();
  writeFileSync(join(root, "list_users.sql"), "select id, name from users order by id\n");
  writeFileSync(join(root, "get_user.sql"), "select id, name from users where id = :id\n");
  const compilerOptions = { target: "esnext", module: "nodenext", lib: ["esnext"], types: [], strict: true, noEmit: true, skipLibCheck: true, allowImportingTsExtensions: true };
  writeFileSync(join(root, "tsconfig.json"), JSON.stringify({ compilerOptions, contentMappers: [{ package: "reylo" }], include: ["main.ts"] }));
  const tsc = () => {
    const r = spawnSync(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json", "--runExternalCode", "--pretty", "false"], { cwd: root, encoding: "utf8" });
    return (r.stdout + r.stderr).trim().split("\n").filter(Boolean).sort();
  };
  const errorsOn = (lines: string[]) => {
    writeFileSync(join(root, "main.ts"), [`import listUsers from "./list_users.sql";`, `import getUser from "./get_user.sql";`, `declare const db: { prepare(sql: string): { all(...params: unknown[]): unknown[] } };`, ...lines, ``].join("\n"));
    return tsc().map((line) => line.replace(/: error (TS\d+):.*/, " $1"));
  };
  assert.deepEqual(errorsOn([
    `await listUsers.run(db);`,
    `await listUsers.run(db, {});`,
    `await listUsers.run(db, undefined);`,
    `await listUsers.run(db, {}, {});`,
    `listUsers.runSync(db);`,
    `listUsers.runSync(db, {});`,
    `await listUsers.try(db, {});`,
    `listUsers.trySync(db, undefined);`,
    `await listUsers.with(db)();`,
    `listUsers.bind();`,
    `listUsers.bind({});`,
    `await getUser.run(db, { id: 1 });`,
  ]), []);
  const refusedLines = [
    `await listUsers.run(db, { id: 1 });`,
    `await listUsers.run(db, 1);`,
    `await listUsers.run(db, "x");`,
    `listUsers.runSync(db, { id: 1 });`,
    `await listUsers.try(db, { id: 1 });`,
    `listUsers.trySync(db, { id: 1 });`,
    `await listUsers.with(db)({ id: 1 });`,
    `listUsers.bind({ id: 1 });`,
    `await listUsers.run(db, { id: 1 }, {});`,
  ];
  assert.deepEqual(errorsOn(refusedLines).map((line) => Number(/^main\.ts\((\d+),/.exec(line)![1])).sort((a, b) => a - b), refusedLines.map((_, i) => i + 4));
});

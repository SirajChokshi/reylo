import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { sqlModule } from "../src/loader.ts";
import { DRIVERS, INDEX, MODULE, ROOT, closeSessions, mysqlDatabase, mysqlLive, pgLive, plain, postgresDatabase, sqlserverDatabase, sqlserverLive } from "./helpers.ts";

// An integer parameter takes a whole number, and refuses a value the driver or the server would
// otherwise read as some integer: a string, a boolean, a fraction, or a number past 2^53 - 1, which
// JavaScript has already rounded. Each dialect's statements are built as a build step builds them.

function project(driver?: string): string {
  const root = mkdtempSync(join(tmpdir(), "reylo-integers-"));
  writeFileSync(join(root, "package.json"), `{ "type": "module" }`);
  mkdirSync(join(root, "node_modules"), { recursive: true });
  if (driver) symlinkSync(join(DRIVERS, driver), join(root, "node_modules", driver));
  symlinkSync(ROOT, join(root, "node_modules", "reylo"));
  return root;
}

async function built(root: string, name: string, sql: string) {
  const file = join(root, `${name}.sql`);
  writeFileSync(file, sql);
  const { code } = await sqlModule(file, sql);
  const out = join(root, `${name}.mjs`);
  writeFileSync(out, code.replace(`from "reylo/module"`, `from ${JSON.stringify(MODULE)}`).replace(`from "reylo"`, `from ${JSON.stringify(INDEX)}`));
  return (await import(pathToFileURL(out).href)).default;
}

const refuses = (run: Promise<unknown> | unknown, pattern: RegExp) => assert.rejects(Promise.resolve(run), pattern);

test("SQLite: an integer parameter takes a whole number, and a BIGINT one a bigint past 2^53 - 1", async () => {
  const root = project();
  const db = new DatabaseSync(join(root, "app.db"));
  db.exec("create table users (id integer primary key, big bigint, flag boolean, n numeric)");
  db.exec("insert into users (id, big, flag, n) values (1, 10, 1, 1), (2, 9007199254740993, 0, 2)");
  writeFileSync(join(root, ".env"), "DATABASE_URL=file:./app.db\n");
  try {
    const byId = await built(root, "by_id", "select id from users where id = :id");
    assert.deepEqual({ ...(await byId.run(db, { id: 1 })) }, { id: 1 });
    assert.deepEqual({ ...(await byId.run(db, { id: 1n })) }, { id: 1 });
    for (const id of ["1", true, 1.5, "abc", 9007199254740992]) await refuses(byId.run(db, { id }), /Parameter "id" is an integer, which takes a whole number/);
    const cast = await built(root, "cast", "select id from users where id = :id::int");
    assert.deepEqual({ ...(await cast.run(db, { id: 1 })) }, { id: 1 });
    await refuses(cast.run(db, { id: true }), /Parameter "id" is an integer, which takes a whole number; got true/);
    const insert = await built(root, "insert", "insert into users (id, big) values (:id, :big) returning big");
    assert.deepEqual({ ...(await insert.run(db, { id: 3, big: 9007199254740993n })) }, { big: 9007199254740993n });
    assert.deepEqual({ ...(await insert.run(db, { id: 4, big: 12 })) }, { big: 12n });
    await refuses(insert.run(db, { id: 5, big: 9007199254740993 }), /Parameter "big" is an integer, which takes a whole number or a bigint; got 9007199254740992, which is past 2\^53 - 1/);
    assert.equal((db.prepare("select count(*) as n from users where id = 5").get() as { n: number }).n, 0);
    const byBig = await built(root, "by_big", "select id from users where big = :big");
    assert.deepEqual(plain(await byBig.run(db, { big: 9007199254740993n })), [{ id: 2 }, { id: 3 }]);
    await refuses(byBig.run(db, { big: "10" }), /Parameter "big" is an integer, which takes a whole number or a bigint; got "10"/);
    // A BOOLEAN column takes the truth value it returns, and a NUMERIC one a number, a string or a boolean.
    const byFlag = await built(root, "by_flag", "select id from users where flag = :flag order by id");
    assert.deepEqual(plain(await byFlag.run(db, { flag: true })), [{ id: 1 }]);
    const byNumeric = await built(root, "by_numeric", "select id from users where n = :n");
    assert.deepEqual(plain(await byNumeric.run(db, { n: "1" })), [{ id: 1 }]);
    assert.deepEqual(plain(await byNumeric.run(db, { n: 1.5 })), []);
  } finally {
    db.close();
    await closeSessions();
  }
});

test("SQL Server: an integer parameter takes a whole number, and a bigint one a bigint or a string of digits", { skip: sqlserverLive, timeout: 120_000 }, async () => {
  const db = await sqlserverDatabase("reylo_integer_params", "create table t (id int not null primary key, big bigint null); insert into t values (1, 10), (2, 9007199254740993);");
  try {
    const root = project("mssql");
    writeFileSync(join(root, ".env"), `DATABASE_URL=${db.url}\n`);
    const byId = await built(root, "by_id", "select id from t where id = @id");
    assert.deepEqual({ ...(await byId.run(db.pool, { id: 1 })) }, { id: 1 });
    for (const id of [1.5, "1", true]) await refuses(byId.run(db.pool, { id }), /Parameter "id" is an integer, which takes a whole number/);
    const cast = await built(root, "cast", "select cast(@id as bigint) as v");
    assert.deepEqual({ ...(await cast.run(db.pool, { id: 9007199254740993n })) }, { v: 9007199254740993n });
    assert.deepEqual({ ...(await cast.run(db.pool, { id: "9007199254740993" })) }, { v: 9007199254740993n });
    assert.deepEqual({ ...(await cast.run(db.pool, { id: 12 })) }, { v: 12n });
    await refuses(cast.run(db.pool, { id: 9007199254740993 }), /Parameter "id" is an integer, which takes a whole number, a bigint, or a string of digits; got 9007199254740992, which is past 2\^53 - 1/);
    const byBig = await built(root, "by_big", "select id from t where big = @big");
    assert.deepEqual(plain(await byBig.run(db.pool, { big: "9007199254740993" })), [{ id: 2 }]);
    await refuses(byBig.run(db.pool, { big: 1.5 }), /Parameter "big" is an integer/);
    await refuses(byBig.run(db.pool, { big: true }), /Parameter "big" is an integer/);
  } finally {
    await db.drop();
    await closeSessions();
  }
});

test("Postgres: an integer parameter takes a whole number, and a bigint one a bigint or a string of digits", { skip: pgLive, timeout: 60_000 }, async () => {
  const own = await postgresDatabase("reylo_integer_params", "create table t (id int primary key, big bigint, ids int[]); insert into t values (1, 10, '{1,2}'), (2, 9007199254740993, '{3}');");
  try {
    const root = project("postgres");
    writeFileSync(join(root, ".env"), `DATABASE_URL=${own.url}\n`);
    const byId = await built(root, "by_id", "select id from t where id = :id");
    assert.deepEqual({ ...(await byId.run(own.sql, { id: 1 })) }, { id: 1 });
    for (const id of [1.5, "1", true]) await refuses(byId.run(own.sql, { id }), /Parameter "id" is an integer, which takes a whole number/);
    const byBig = await built(root, "by_big", "select id from t where big = :big");
    assert.deepEqual(plain(await byBig.run(own.sql, { big: 9007199254740993n })), [{ id: 2 }]);
    assert.deepEqual(plain(await byBig.run(own.sql, { big: "9007199254740993" })), [{ id: 2 }]);
    await refuses(byBig.run(own.sql, { big: 9007199254740993 }), /past 2\^53 - 1/);
    const any = await built(root, "any", "select id from t where id = any(:ids) order by id");
    assert.deepEqual(plain(await any.run(own.sql, { ids: [1, 2] })), [{ id: 1 }, { id: 2 }]);
    await refuses(any.run(own.sql, { ids: [1, 1.5] }), /Parameter "ids" is an integer, which takes a whole number; got 1.5/);
    await refuses(any.run(own.sql, { ids: ["1"] }), /Parameter "ids" is an integer/);
  } finally {
    await own.drop();
    await closeSessions();
  }
});

test("MySQL: an integer parameter takes a whole number, and a bigint one a bigint or a string of digits", { skip: mysqlLive, timeout: 60_000 }, async () => {
  const own = await mysqlDatabase("reylo_integer_params", "create table t (id int primary key, big bigint); insert into t values (1, 10), (2, 9007199254740993);");
  try {
    const root = project("mysql2");
    writeFileSync(join(root, ".env"), `DATABASE_URL=${own.url}\n`);
    const byId = await built(root, "by_id", "select id from t where id = :id");
    assert.deepEqual({ ...(await byId.run(own.db, { id: 1 })) }, { id: 1 });
    for (const id of [1.5, "1", true]) await refuses(byId.run(own.db, { id }), /Parameter "id" is an integer, which takes a whole number/);
    const byBig = await built(root, "by_big", "select id from t where big = :big");
    assert.deepEqual(plain(await byBig.run(own.db, { big: 9007199254740993n })), [{ id: 2 }]);
    assert.deepEqual(plain(await byBig.run(own.db, { big: "9007199254740993" })), [{ id: 2 }]);
    await refuses(byBig.run(own.db, { big: 9007199254740993 }), /past 2\^53 - 1/);
  } finally {
    await own.drop();
    await closeSessions();
  }
});

// The checks of a parameter's value by its kind, which a module imports only where a parameter
// has that kind (src/loader.ts, `moduleImports`), so that a bundle holds the checks its
// statements need and no other. A query defined by hand with `defineQuery` has every one.
import type { Dialect } from "./execute.ts";
import type { EngineType } from "./engine-type.ts";
import { describe, ParameterError, wholeArrayKind, zoned, type Kind } from "./values.ts";

// A date or time value's type says whether it has a zone (src/render.ts),
// and a value that would be read in a zone nobody chose is refused before the
// statement runs. A `timestamp` or a `date` (MySQL's DATETIME and TIMESTAMP are the engine's
// `timestamp`) takes no Date: pg and mysql2 wrote its wall-clock time in the app's zone,
// postgres.js in the server's, PGlite and Bun.sql in UTC, and Bun.sql's `date` failed in every
// zone. A `timestamptz` takes a string that names its zone, which is what `run` returns for one:
// without a zone the server reads the text in the session's TimeZone, which the driver or the
// server sets, and a Date is refused too, as every other type's value is but a string,
// with the call that writes it as one.


export function checkTime(kind: Kind, name: string, v: unknown): void {
  if (v == null) return;
  if (kind.endsWith("[]")) {
    if (Array.isArray(v)) for (const e of v) checkTime(element(kind, e), name, e);
    return;
  }
  if (kind === "timestamptz") {
    if (v instanceof Date) {
      throw new ParameterError(`Parameter "${name}" is a timestamptz, which takes the instant as a string that names its zone, as \`.run()\` returns one, not a Date: pass date.toISOString() ("2026-10-12T19:06:48.282Z").`);
    }
    if (typeof v === "string" && !zoned.test(v.trim())) {
      throw new ParameterError(`Parameter "${name}" is a timestamptz, an instant, so a string for it names its zone ("2026-10-12T19:06:48.282Z", "2026-10-12 19:06:48+09", "2026-10-12 19:06:48 America/Los_Angeles"); got ${JSON.stringify(v)}, which the server would read in the session's time zone.`);
    }
  } else if (v instanceof Date && kind.split("|").every((part) => part === "timestamp" || part === "date")) {
    throw new ParameterError(`Parameter "${name}" is a ${kind === "date" ? "date" : "timestamp"} without a time zone, so it takes the wall-clock text ("2026-10-12 19:06:48.282", "2026-10-12"), not a Date: drivers write a Date's time in different zones (the app's, the server's or UTC).`);
  }
}

/**
 * The kind an element `e` of an array of `kind` has: an array inside one that holds no whole arrays
 * is another level of it, of its kind; anything else is an element, and a whole array (a domain
 * over an array type, `{int[]}`) is an array of its own kind.
 */
function element(kind: Kind, e: unknown): Kind {
  const inner = kind.slice(0, -2);
  const whole = wholeArrayKind(inner);
  if (Array.isArray(e) && whole === undefined) return kind;
  return whole ?? inner;
}

// A binary parameter takes a Uint8Array (a Buffer is one), as `.run()` returns binary data and
// as a structured parameter's binary member does (src/rows.ts). Anything else would reach the
// driver as it is, and a string means something different on each database: Postgres reads it
// as bytea's hex or escape text, MySQL stores the bytes of its UTF-8, and SQLite stores it as
// TEXT, which comes back a string. So base64 text was stored as its own letters.
export function checkBinary(kind: Kind, name: string, v: unknown): void {
  if (v == null) return;
  if (kind.endsWith("[]")) {
    if (Array.isArray(v)) for (const e of v) checkBinary(element(kind, e), name, e);
    return;
  }
  if (kind !== "bytes" || v instanceof Uint8Array) return;
  throw new ParameterError(`Parameter "${name}" is binary data, so it takes a Uint8Array (a Buffer is one), as \`.run()\` returns one; got ${describe(v)}. ${v instanceof ArrayBuffer ? "Wrap an ArrayBuffer in one: new Uint8Array(buffer)." : "Decode base64 or hex text into one first."}`);
}

// NaN and an infinity, which JSON.stringify writes as null, go only where the database holds them.
// MySQL holds neither, and its drivers fail in their own ways (mysql2's "DOUBLE value is out of
// range", mariadb's "Unknown column 'NaN'"); SQLite holds no NaN, which every driver but libSQL
// binds as NULL; and a Postgres float holds both, a numeric with a precision NaN alone, as the
// type says. Elsewhere on Postgres the server refuses the text, and ClickHouse's values are
// checked where they are written (src/decode-clickhouse.ts).
export function checkNonFinite(type: EngineType | undefined, name: string, v: unknown, dialect: Dialect): void {
  if (typeof v !== "number" || Number.isFinite(v) || dialect === "clickhouse") return;
  if (dialect === "mysql") throw new ParameterError(`Parameter "${name}" is ${v}, which MySQL holds no value for.`);
  if (dialect === "sqlite") {
    if (Number.isNaN(v)) throw new ParameterError(`Parameter "${name}" is NaN, which SQLite holds no value for: it would be bound as NULL.`);
    return;
  }
  if (type?.kind !== "float" && type?.kind !== "decimal") return;
  if (!(Number.isNaN(v) ? type.nan : type.infinity)) throw new ParameterError(`Parameter "${name}" is ${v}, which its type${type.kind === "decimal" ? ", a numeric with a precision," : ""} holds no value for.`);
}

// An integer parameter takes a whole number, and a 64-bit one a BigInt too (a string of digits
// outside SQLite, as its type says): a driver or a server left to itself reads another value as
// some integer, and the statement then matches, or stores, a value nobody passed. SQLite compares
// the text '1' and the integer 1 as INTEGER affinity reads them, and reads `true` as 1 once it is
// bound as 1 or as the REAL 1.0; SQL Server's `int` parameter rounds 1.5 to 2, or compares it as
// the float, where the literal 1.5 matches no row; and a number past 2^53 - 1 is already rounded,
// so it names another integer than the one written. A kind that may be a float, text or a BLOB
// beside the integer (a SQLite NUMERIC's, or what a declared column stores outside a STRICT table)
// takes the value the database reads it as, since the column may hold one.
function takesOther(part: string): boolean {
  return part === "float" || part === "text" || part === "bytes" || part === "unknown" || part.startsWith("(") || part.startsWith("{");
}

function holdsInteger(kind: Kind): boolean {
  return kind.replace(/\[\]/g, "").split("|").some((p) => p === "int" || p === "int8");
}

export function checkInteger(kind: Kind, name: string, v: unknown, dialect: Dialect): void {
  if (v == null || !holdsInteger(kind)) return;
  if (kind.endsWith("[]")) {
    if (!Array.isArray(v)) return;
    const inner = kind.slice(0, -2);
    // A nested array is another level of the same array, which Postgres stores at any depth.
    for (const e of v) checkInteger(Array.isArray(e) && !inner.endsWith("[]") ? kind : inner, name, e, dialect);
    return;
  }
  const parts = kind.split("|");
  if (parts.some(takesOther)) return;
  const wide = parts.some((p) => p === "int8" || p.endsWith("int8"));
  const digits = wide && dialect !== "sqlite";
  const takes = wide ? (digits ? "a whole number, a bigint, or a string of digits" : "a whole number or a bigint") : "a whole number";
  const fail = (why: string): never => {
    throw new ParameterError(`Parameter "${name}" is an integer, which takes ${takes}; got ${describe(v)}${why}.`);
  };
  if (typeof v === "bigint") return;
  if (typeof v === "number") {
    if (!Number.isInteger(v)) fail(", which is not a whole number");
    if (!Number.isSafeInteger(v)) fail(", which is past 2^53 - 1, where a number stops being exact: pass it as a bigint");
    return;
  }
  if (digits && typeof v === "string" && /^[+-]?\d+$/.test(v.trim())) return;
  fail("");
}

/** The checks a module passes, each where a parameter of its statement needs it. */
export type ValueChecks = { readonly time?: typeof checkTime; readonly binary?: typeof checkBinary; readonly nonFinite?: typeof checkNonFinite; readonly integer?: typeof checkInteger };

/** Every check, which `defineQuery` passes. */
export const allValueChecks: ValueChecks = { time: checkTime, binary: checkBinary, nonFinite: checkNonFinite, integer: checkInteger };

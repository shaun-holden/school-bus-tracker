import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { closeSync, openSync, rmSync, writeFileSync } from "node:fs";
import type { Pool, PoolClient } from "pg";
import { is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "../shared/schema";
import { planFieldsFor } from "../server/billingRules";

// Q324: clears ONE school's test data in one transaction, keeping the school
// (companies row), its admin logins and its configuration rows.
//
// Run (dry run, the default: every step runs, then everything rolls back):
//   npx tsx scripts/clear-company-data.ts --company-id <id> --confirm-name "<exact school name>"
// Add --execute to commit, --clear-billing to reset the school's billing to
// what the subscription-deleted webhook writes, --report <file> to also write
// the output lines to a file (a NEW file in an existing folder, created
// before the transaction starts; Q324b).
// --clear-billing first asks the billing provider about the stored
// subscription and refuses unless it no longer exists or has ended (Q324b).
// "No longer exists" counts only with a live billing key; a stored customer id
// (with or without a subscription id) has every subscription of that customer
// checked (Q324c, Q324d).
// The school must keep an ACTIVE admin with a password (Q324b).
//
// Output is counts only: never a name, email, phone or any id but the school's.
// Like scripts/seed-sample-company.ts (Q312), the arguments are checked before
// the database module (and .env) load, and nothing runs on import.

export const USAGE =
  'Usage: npx tsx scripts/clear-company-data.ts --company-id <id> --confirm-name "<exact school name>" [--clear-billing] [--execute] [--report <file>]';

/** A refusal: nothing was changed. The message never carries PII. */
export class Refusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Refusal";
  }
}

export interface ClearOptions {
  companyId: string;
  confirmName: string;
  clearBilling: boolean;
  execute: boolean;
  reportPath?: string;
}

export function parseClearArgs(argv: string[]): ClearOptions {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        "company-id": { type: "string" },
        "confirm-name": { type: "string" },
        "clear-billing": { type: "boolean" },
        execute: { type: "boolean" },
        report: { type: "string" },
      },
    }));
  } catch {
    // parseArgs's own message may echo what was typed: never print it.
    throw new Refusal(`Unknown, repeated-value or malformed argument. ${USAGE}`);
  }
  const companyId = values["company-id"];
  const confirmName = values["confirm-name"];
  const report = values.report;
  if (typeof companyId !== "string" || companyId.trim() === "") {
    throw new Refusal(`--company-id is missing. ${USAGE}`);
  }
  if (typeof confirmName !== "string" || confirmName === "") {
    throw new Refusal(`--confirm-name is missing. ${USAGE}`);
  }
  if (report !== undefined && (typeof report !== "string" || report.trim() === "")) {
    throw new Refusal(`--report needs a file path. ${USAGE}`);
  }
  return {
    companyId: companyId.trim(),
    confirmName,
    clearBilling: values["clear-billing"] === true,
    execute: values.execute === true,
    reportPath: typeof report === "string" ? report : undefined,
  };
}

// ---------------------------------------------------------------------------
// What gets deleted.
//
// A "set" is the ids of one parent table's rows that go; they are collected
// into temp tables first, then every table is deleted child-first.
// - A table WITH a company column loses its rows of this school, plus rows
//   with NO company that point at a doomed row (legacy rows, e.g. old shift
//   reports). A row of another school is never deleted.
// - A table WITHOUT a company column loses the rows whose owner (`owners`)
//   is doomed.
// Before deleting, every foreign key that points at a doomed row is checked:
// a row that would survive (another school's row) makes the script refuse,
// since deleting its target would either fail or cascade into that school.
// ---------------------------------------------------------------------------

export type SetName = "users" | "schools" | "routes" | "stops" | "students" | "buses" | "notices" | "linkCodes";

interface Ref {
  column: string;
  set: SetName;
  /** A real foreign key in the database (checked for survivors before deleting). */
  fk: boolean;
}

export interface Step {
  table: string;
  company: boolean;
  /** For a company table: references that tie a NO-company row to this school. */
  refs: Ref[];
  /** For a table without a company column: a row goes when one of these is doomed. */
  owners?: Ref[];
  /** This table's doomed ids are collected into this set. */
  set?: SetName;
}

const r = (column: string, set: SetName, fk = true): Ref => ({ column, set, fk });

/** Delete order: children first. */
export const STEPS: readonly Step[] = [
  { table: "notification_reads", company: false, refs: [r("parent_id", "users")], owners: [r("notification_id", "notices")] },
  { table: "parent_child_links", company: false, refs: [r("parent_id", "users"), r("link_code_id", "linkCodes")], owners: [r("student_id", "students")] },
  { table: "emergency_contacts", company: false, refs: [], owners: [r("student_id", "students")] },
  { table: "student_check_ins", company: true, refs: [r("student_id", "students"), r("parent_id", "users"), r("driver_id", "users"), r("route_id", "routes"), r("bus_id", "buses")] },
  { table: "student_attendance", company: true, refs: [r("student_id", "students"), r("driver_id", "users"), r("route_id", "routes")] },
  { table: "attendance", company: true, refs: [r("student_id", "students"), r("route_id", "routes")] },
  { table: "direct_messages", company: true, refs: [r("sender_id", "users"), r("recipient_id", "users"), r("student_id", "students")] },
  { table: "system_notifications", company: true, refs: [r("sender_id", "users"), r("recipient_id", "users"), r("route_id", "routes")] },
  { table: "route_stop_completions", company: true, refs: [r("route_stop_id", "stops"), r("route_id", "routes"), r("bus_id", "buses"), r("driver_id", "users")] },
  { table: "bus_journeys", company: true, refs: [r("bus_id", "buses"), r("driver_id", "users"), r("route_id", "routes"), r("school_id", "schools")] },
  { table: "school_visits", company: true, refs: [r("driver_id", "users", false), r("school_id", "schools", false), r("route_id", "routes", false)] },
  { table: "driver_shift_reports", company: true, refs: [r("driver_id", "users"), r("bus_id", "buses"), r("route_id", "routes")] },
  { table: "vehicle_issues", company: true, refs: [r("bus_id", "buses"), r("driver_id", "users")] },
  { table: "driver_tasks", company: true, refs: [r("assigned_to_id", "users"), r("assigned_by_id", "users")] },
  { table: "admin_requests", company: true, refs: [r("driver_id", "users")] },
  { table: "driver_invitations", company: true, refs: [r("driver_id", "users")] },
  { table: "invitations", company: true, refs: [r("invited_by_id", "users")] },
  { table: "route_skips", company: true, refs: [r("route_id", "routes"), r("created_by_id", "users")] },
  { table: "parent_notifications", company: true, refs: [r("route_id", "routes"), r("bus_id", "buses"), r("created_by_id", "users"), r("target_parent_id", "users")], set: "notices" },
  { table: "link_codes", company: true, refs: [r("student_id", "students"), r("created_by_id", "users")], set: "linkCodes" },
  { table: "students", company: true, refs: [r("parent_id", "users"), r("school_id", "schools"), r("route_id", "routes"), r("stop_id", "stops")], set: "students" },
  { table: "buses", company: true, refs: [r("driver_id", "users"), r("current_route_id", "routes")], set: "buses" },
  { table: "route_schools", company: false, refs: [r("school_id", "schools")], owners: [r("route_id", "routes")] },
  { table: "route_stops", company: false, refs: [r("school_id", "schools")], owners: [r("route_id", "routes")], set: "stops" },
  { table: "routes", company: true, refs: [r("driver_id", "users"), r("school_id", "schools")], set: "routes" },
  { table: "schools", company: true, refs: [], set: "schools" },
  { table: "device_tokens", company: false, refs: [], owners: [r("user_id", "users", false)] },
  { table: "password_credentials", company: false, refs: [], owners: [r("user_id", "users")] },
  { table: "sessions", company: false, refs: [], owners: [r("sess->'passport'->>'user'", "users", false)] },
  { table: "users", company: true, refs: [], set: "users" },
];

/** Kept: the school's configuration rows (and its companies row, which has no company column). */
export const KEPT_CONFIG_TABLES = ["company_settings", "company_modules", "company_roles", "departments"] as const;

/**
 * Q393a (decision J, keep forever): the trip record is never cleared. A school
 * with any row in these tables is refused before anything is deleted.
 */
export const REFUSE_IF_ROWS = ["trips", "trip_events"] as const;

export const TRIP_RECORD_REFUSAL =
  "This school has trip records, which are kept forever: it can't be cleared. Nothing was changed.";

/** Order the sets are collected in: each one only reads sets before it. */
const SET_ORDER: readonly SetName[] = ["users", "schools", "routes", "stops", "students", "buses", "notices", "linkCodes"];

const tempTable = (set: SetName) => `q324_${set}`;
const inSet = (expr: string, set: SetName) => `${expr} IN (SELECT id FROM ${tempTable(set)})`;
const anyRef = (refs: readonly Ref[]) => refs.map((x) => inSet(x.column, x.set)).join(" OR ");

/** The WHERE clause that picks this table's rows to delete ($1 = the school's id). */
export function deleteWhere(step: Step): string {
  if (step.table === "users") return inSet("id", "users");
  if (step.company) {
    return step.refs.length
      ? `company_id = $1 OR (company_id IS NULL AND (${anyRef(step.refs)}))`
      : `company_id = $1`;
  }
  return anyRef(step.owners ?? []);
}

/** Ids of a set's table that belong to ANOTHER school ($1 = this school). A stop's school is its route's. */
function otherSchoolIds(set: SetName): string {
  if (set === "stops") {
    return `SELECT rs.id FROM route_stops rs JOIN routes ro ON ro.id = rs.route_id WHERE ro.company_id IS NOT NULL AND ro.company_id <> $1`;
  }
  const step = STEPS.find((s) => s.set === set);
  if (!step) throw new Error(`no step collects ${set}`);
  return `SELECT id FROM ${step.table} WHERE company_id IS NOT NULL AND company_id <> $1`;
}

/**
 * Q324d: counts the no-company rows of a company table that would be deleted
 * (a ref points at a doomed row) while another ref points at another school's
 * row. Null for tables without such rows.
 */
export function mixedLegacyRowsSql(step: Step): string | null {
  if (!step.company || step.refs.length === 0) return null;
  const elsewhere = step.refs.map((x) => `${x.column} IN (${otherSchoolIds(x.set)})`).join(" OR ");
  return `SELECT count(*)::int AS n FROM ${step.table} WHERE company_id IS NULL AND (${anyRef(step.refs)}) AND (${elsewhere})`;
}

/**
 * Doomed users: every user of the school except admins (and never a master
 * admin), plus each NO-company parent whose only ties are to this school.
 * A no-company parent with any tie elsewhere (a child of another school, or a
 * row of another school pointing at them) is kept; only their links to this
 * school's students go.
 */
function userTieElsewhere(): string {
  const parts = [
    `EXISTS (SELECT 1 FROM parent_child_links l JOIN students s ON s.id = l.student_id WHERE l.parent_id = u.id AND s.company_id IS DISTINCT FROM $1)`,
    `EXISTS (SELECT 1 FROM students s WHERE s.parent_id = u.id AND s.company_id IS DISTINCT FROM $1)`,
  ];
  for (const step of STEPS) {
    if (!step.company) continue;
    for (const ref of step.refs) {
      if (ref.set !== "users") continue;
      parts.push(`EXISTS (SELECT 1 FROM ${step.table} t WHERE t.${ref.column} = u.id AND t.company_id IS NOT NULL AND t.company_id <> $1)`);
    }
  }
  return parts.join(" OR ");
}

const NO_COMPANY_PARENT_TIED_HERE =
  `u.company_id IS NULL AND u.role = 'parent' AND (` +
  `EXISTS (SELECT 1 FROM parent_child_links l JOIN students s ON s.id = l.student_id WHERE l.parent_id = u.id AND s.company_id = $1)` +
  ` OR EXISTS (SELECT 1 FROM students s WHERE s.parent_id = u.id AND s.company_id = $1))`;

function collectSetSql(set: SetName): string {
  if (set === "users") {
    return (
      `INSERT INTO ${tempTable("users")} SELECT u.id FROM users u WHERE ` +
      `(u.company_id = $1 AND u.role NOT IN ('admin', 'master_admin')) OR ` +
      `(${NO_COMPANY_PARENT_TIED_HERE} AND NOT (${userTieElsewhere()}))`
    );
  }
  const step = STEPS.find((s) => s.set === set);
  if (!step) throw new Error(`no step collects ${set}`);
  return `INSERT INTO ${tempTable(set)} SELECT id FROM ${step.table} WHERE ${deleteWhere(step)}`;
}

/**
 * Every table in shared/schema.ts with a company column must be deleted by a
 * step, be a kept config table or be in REFUSE_IF_ROWS; every column a step names must exist. A new
 * table added without script support makes the script refuse.
 */
export function checkCoverage(): void {
  const columnsByTable = new Map<string, Set<string>>();
  for (const value of Object.values(schema)) {
    if (!is(value, PgTable)) continue;
    const cfg = getTableConfig(value);
    columnsByTable.set(cfg.name, new Set(cfg.columns.map((c) => c.name)));
  }
  const handled = new Set<string>([...STEPS.map((s) => s.table), ...KEPT_CONFIG_TABLES, ...REFUSE_IF_ROWS]);
  for (const [table, cols] of Array.from(columnsByTable)) {
    if (cols.has("company_id") && !handled.has(table)) {
      throw new Refusal(`Table ${table} has a company column but this script does not clear it: update the script first.`);
    }
  }
  for (const step of STEPS) {
    const cols = columnsByTable.get(step.table);
    if (!cols) throw new Refusal(`Table ${step.table} is not in shared/schema.ts: update the script first.`);
    if (step.company !== cols.has("company_id")) {
      throw new Refusal(`Table ${step.table}: company column mismatch: update the script first.`);
    }
    for (const ref of [...step.refs, ...(step.owners ?? [])]) {
      if (step.table === "sessions") continue; // the JSON expression, not a column
      if (!cols.has(ref.column)) throw new Refusal(`Table ${step.table} has no column ${ref.column}: update the script first.`);
    }
  }
}

export interface ClearDeps {
  /** Where each output line goes (default console.log). */
  log?: (line: string) => void;
  /** Test hook: runs after each table's delete, inside the transaction. */
  afterStep?: (table: string) => void | Promise<void>;
}

export interface ClearResult {
  lines: string[];
  committed: boolean;
}

/** The school's stored billing ids (subscription, customer). */
type BillingIds = { sub: string | null; cus: string | null };

export const LIVE_SUBSCRIPTION_REFUSAL = "A subscription is still live for this school: cancel it first.";

/** Billing statuses after which the provider no longer charges the subscription. */
const ENDED_SUBSCRIPTION_STATUSES = ["canceled", "incomplete_expired"];

export const NOT_LIVE_KEY_REFUSAL = "The billing key is not a live key: can't confirm the subscription is gone.";

export type BillingCheck =
  | "none"
  | "missing (live key)"
  | "canceled"
  | "customer: no live subscriptions"
  | "customer: missing (live key)";

/**
 * Q324c: true only for a live-mode key: the key type (sk secret, rk restricted)
 * followed by "_live_". Reads the prefix only; the key is never printed.
 */
export function isLiveBillingKey(key: string | undefined): boolean {
  return /^(sk|rk)_live_/.test(key ?? "");
}

/**
 * Q324c: "No such object" proves nothing with a key of another mode (a test
 * key asked about a live id answers resource_missing too), so it counts only
 * when the key in use (STRIPE_SECRET_KEY, the one server/stripeClient uses)
 * is a live key.
 */
function missingWithLiveKeyOnly(): "missing (live key)" {
  if (isLiveBillingKey(process.env.STRIPE_SECRET_KEY)) return "missing (live key)";
  throw new Refusal(NOT_LIVE_KEY_REFUSAL);
}

/** A provider call: resource_missing → the live-key rule; any other error → logged by name and code, refused. */
async function billingLookup<T>(call: () => Promise<T>): Promise<T | "missing (live key)"> {
  try {
    return await call();
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === "resource_missing") return missingWithLiveKeyOnly();
    console.error(`Billing lookup failed: ${errorSummary(err)}`);
    throw new Refusal(LIVE_SUBSCRIPTION_REFUSAL);
  }
}

/**
 * Q324b/Q324c: --clear-billing must never unlink a subscription the provider
 * still bills (charges would go on and its webhooks would stop matching the
 * school). Looked up through the server's own billing client, imported only
 * here, after the arguments passed.
 * - A subscription id: it must have ended, or not exist (live key only).
 * - A customer id (Q324d: whenever one is stored, with or without a
 *   subscription id): every subscription of that customer (all statuses)
 *   must have ended, or the customer must not exist (live key only). An
 *   empty list proves nothing under a key of the other mode either, so it
 *   too counts only with a live key.
 * Anything else is a refusal. Returns one result per check; no id or key is printed.
 */
export async function checkBillingEnded(subscriptionId: string | null, customerId: string | null): Promise<BillingCheck[]> {
  if (!subscriptionId && !customerId) return ["none"];
  const results: BillingCheck[] = [];
  const stripe = await billingLookup(async () => {
    const { getUncachableStripeClient } = await import("../server/stripeClient");
    return getUncachableStripeClient();
  });
  if (stripe === "missing (live key)") throw new Refusal(LIVE_SUBSCRIPTION_REFUSAL);

  if (subscriptionId) {
    const sub = await billingLookup(() => stripe.subscriptions.retrieve(subscriptionId));
    if (sub === "missing (live key)") results.push(sub);
    else if (ENDED_SUBSCRIPTION_STATUSES.includes(sub.status)) results.push("canceled");
    else throw new Refusal(LIVE_SUBSCRIPTION_REFUSAL);
  }
  if (!customerId) return results;

  const page = await billingLookup(() =>
    stripe.subscriptions.list({ customer: customerId, status: "all", limit: 100 }),
  );
  if (page === "missing (live key)") return [...results, "customer: missing (live key)"];
  // More than one page: not checked, so refused.
  if (page.has_more || page.data.some((s) => !ENDED_SUBSCRIPTION_STATUSES.includes(s.status))) {
    throw new Refusal(LIVE_SUBSCRIPTION_REFUSAL);
  }
  if (page.data.length === 0) missingWithLiveKeyOnly();
  return [...results, "customer: no live subscriptions"];
}

/** Thrown when the transaction ended but the report file could not be written. */
export class ReportWriteError extends Error {
  constructor(readonly committed: boolean, readonly writeError: unknown) {
    super(reportFailureLine(committed, writeError));
    this.name = "ReportWriteError";
  }
}

/** Says plainly whether the database changes were kept (never "rolled back" after a commit). */
export function reportFailureLine(committed: boolean, err: unknown): string {
  return committed
    ? `The report file could not be written (${errorSummary(err)}). The changes WERE COMMITTED: the counts above are what was deleted.`
    : `The report file could not be written (${errorSummary(err)}). This was a dry run: nothing was changed.`;
}

/**
 * Q324b (I1): the report file is created empty BEFORE the transaction, with an
 * exclusive open: its folder must exist, and nothing (no file, no symlink) may
 * be at that path yet. Otherwise refuse.
 */
function createReportFile(path: string): void {
  try {
    closeSync(openSync(path, "wx"));
  } catch (err) {
    throw new Refusal(
      `--report cannot be used (${errorSummary(err)}): give a new file name, not an existing file or link, in a folder that exists. Nothing was changed.`,
    );
  }
}

/** Runs the whole clear in one transaction; rolls back unless opts.execute. Throws Refusal or the error. */
export async function clearCompanyData(pool: Pool, opts: ClearOptions, deps: ClearDeps = {}): Promise<ClearResult> {
  checkCoverage();
  const log = deps.log ?? ((line: string) => console.log(line));
  const id = opts.companyId;
  const lines: string[] = [];
  const out = (line: string) => {
    lines.push(line);
    log(line);
  };

  // Before BEGIN: the school, its name, the billing provider, the report file.
  const { rows: pre } = await pool.query<BillingIds & { name: string }>(
    "SELECT name, stripe_subscription_id AS sub, stripe_customer_id AS cus FROM companies WHERE id = $1",
    [id],
  );
  if (pre.length === 0) throw new Refusal("No school has that id. Nothing was changed.");
  if (pre[0].name !== opts.confirmName) {
    throw new Refusal("--confirm-name does not match the school's name exactly. Nothing was changed.");
  }
  const billingCheck = opts.clearBilling ? await checkBillingEnded(pre[0].sub, pre[0].cus) : null;
  if (opts.reportPath) createReportFile(opts.reportPath);

  try {
    return await clearInTransaction(pool, opts, deps, id, lines, out, { sub: pre[0].sub, cus: pre[0].cus }, billingCheck);
  } catch (err) {
    // Nothing was written to the report yet: remove the empty file.
    if (opts.reportPath && !(err instanceof ReportWriteError)) rmSync(opts.reportPath, { force: true });
    throw err;
  }
}

async function clearInTransaction(
  pool: Pool,
  opts: ClearOptions,
  deps: ClearDeps,
  id: string,
  lines: string[],
  out: (line: string) => void,
  checked: BillingIds,
  billingCheck: BillingCheck[] | null,
): Promise<ClearResult> {
  const client: PoolClient = await pool.connect();
  // $1 is the school's id; a statement without it must get no parameters.
  const run = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string) =>
    client.query<T>(sql, sql.includes("$1") ? [id] : []);
  let committed = false;
  try {
    await client.query("BEGIN");
    try {
      const { rows: found } = await client.query<BillingIds & { name: string }>(
        "SELECT name, stripe_subscription_id AS sub, stripe_customer_id AS cus FROM companies WHERE id = $1 FOR UPDATE",
        [id],
      );
      if (found.length === 0) throw new Refusal("No school has that id. Nothing was changed.");
      if (found[0].name !== opts.confirmName) {
        throw new Refusal("--confirm-name does not match the school's name exactly. Nothing was changed.");
      }
      // The billing ids checked with the provider are still the ones stored.
      if (opts.clearBilling && (found[0].sub !== checked.sub || found[0].cus !== checked.cus)) {
        throw new Refusal("The school's subscription changed during the run: run it again. Nothing was changed.");
      }
      // Q393a (decision J): trip records are kept forever. Dry run and execute
      // both refuse here, before any delete.
      for (const table of REFUSE_IF_ROWS) {
        const { rows } = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1`,
          [id],
        );
        if (rows[0].n > 0) throw new Refusal(TRIP_RECORD_REFUSAL);
      }
      const { rows: adminRows } = await run<{ n: number; login: number }>(
        `SELECT count(*)::int AS n,
                (count(*) FILTER (WHERE coalesce(u.is_active, true)
                  AND EXISTS (SELECT 1 FROM password_credentials p WHERE p.user_id = u.id)))::int AS login
           FROM users u WHERE u.company_id = $1 AND u.role = 'admin'`,
      );
      const keptAdmins = adminRows[0].n;
      // Q324b (I2): a way in = an ACTIVE role-admin user WITH a password.
      const loginAdmins = adminRows[0].login;
      if (loginAdmins === 0) {
        throw new Refusal(
          "The school has no active admin with a password, so nobody could log in afterwards. Nothing was changed.",
        );
      }

      out(`school ${id}: ${opts.execute ? "EXECUTE" : "DRY RUN"}`);
      for (const check of billingCheck ?? []) out(`billing check: ${check}`);

      for (const set of SET_ORDER) {
        await client.query(`CREATE TEMP TABLE ${tempTable(set)} (id varchar PRIMARY KEY) ON COMMIT DROP`);
        await run(collectSetSql(set));
      }

      // Shared no-company parents: tied here but kept (counted before any delete).
      const { rows: sharedRows } = await run<{ n: number }>(
        `SELECT count(*)::int AS n FROM users u WHERE ${NO_COMPANY_PARENT_TIED_HERE} AND NOT (${inSet("u.id", "users")})`,
      );
      const { rows: driverAdminRows } = await run<{ n: number }>(
        `SELECT count(*)::int AS n FROM users u WHERE ${inSet("u.id", "users")} AND u.role = 'driver_admin'`,
      );

      // Refuse when a surviving row (another school's) points at a doomed row.
      const blocked: string[] = [];
      for (const step of STEPS) {
        for (const ref of [...step.refs, ...(step.owners ?? [])]) {
          if (!ref.fk) continue;
          const { rows } = await run<{ n: number }>(
            `SELECT count(*)::int AS n FROM ${step.table} WHERE ${inSet(ref.column, ref.set)} AND NOT (${deleteWhere(step)})`,
          );
          if (rows[0].n > 0) blocked.push(`${step.table}.${ref.column} (${rows[0].n})`);
        }
      }
      if (blocked.length) {
        throw new Refusal(`Rows outside this school point at its data: ${blocked.join(", ")}. Nothing was changed.`);
      }

      // Q324d: a no-company row that would go (it points here) but also points
      // at another school's row belongs partly to that school: refuse.
      const mixed: string[] = [];
      for (const step of STEPS) {
        const sql = mixedLegacyRowsSql(step);
        if (!sql) continue;
        const { rows } = await run<{ n: number }>(sql);
        if (rows[0].n > 0) mixed.push(`${step.table} (${rows[0].n})`);
      }
      if (mixed.length) {
        throw new Refusal(
          `Rows with no school point at this school AND at another school: ${mixed.join(", ")}. Nothing was changed.`,
        );
      }

      const verb = opts.execute ? "deleted" : "would delete";
      for (const step of STEPS) {
        const res = await run(`DELETE FROM ${step.table} WHERE ${deleteWhere(step)}`);
        out(`${step.table}: ${verb} ${res.rowCount ?? 0}`);
        if (deps.afterStep) await deps.afterStep(step.table);
      }

      out(`admin users kept: ${keptAdmins}`);
      out(`kept admins able to log in: ${loginAdmins}`);
      out(`deleted driver_admins: ${driverAdminRows[0].n}`);
      for (const table of KEPT_CONFIG_TABLES) {
        const { rows } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1`, [id]);
        out(`${table}: kept ${rows[0].n}`);
      }
      out(`no-company parents kept (linked to another school too; only their links here removed): ${sharedRows[0].n}`);

      if (opts.clearBilling) {
        // What WebhookHandlers.handleSubscriptionDeleted writes, plus both billing ids cleared.
        const plan = planFieldsFor("canceled", "starter");
        await client.query(
          `UPDATE companies SET stripe_customer_id = NULL, stripe_subscription_id = NULL, billing_status = 'canceled',
             plan_type = $2, staff_user_limit = $3, parent_user_limit = $4, parent_portal_enabled = $5, gps_enabled = $6,
             trial_ends_at = NULL, current_period_end = NULL, updated_at = now()
           WHERE id = $1`,
          [id, plan.planType, plan.staffUserLimit, plan.parentUserLimit, plan.parentPortalEnabled, plan.gpsEnabled],
        );
      }
      out(`billing cleared: ${opts.clearBilling ? (opts.execute ? "yes" : "yes (would)") : "no"}`);

      if (opts.execute) {
        await client.query("COMMIT");
        committed = true;
        out("EXECUTED: committed");
      } else {
        await client.query("ROLLBACK");
        out("DRY RUN: rolled back");
      }
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    }
  } finally {
    client.release();
  }

  if (opts.reportPath) {
    try {
      // The file was created empty before BEGIN; fill it now.
      writeFileSync(opts.reportPath, lines.join("\n") + "\n", { encoding: "utf8", flag: "r+" });
    } catch (err) {
      const failure = new ReportWriteError(committed, err);
      console.error(failure.message);
      throw failure;
    }
  }
  return { lines, committed };
}

/** The error's name and code only, never the whole error (Q316). */
export function errorSummary(err: unknown): string {
  const e = (err && typeof err === "object" ? err : {}) as Record<string, unknown>;
  const name = typeof e.name === "string" ? e.name : "Error";
  const code = typeof e.code === "string" ? e.code : "none";
  return `${name} (code ${code})`;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  let opts: ClearOptions;
  try {
    opts = parseClearArgs(argv);
  } catch (err) {
    console.error(err instanceof Refusal ? `Refused: ${err.message}` : `Failed: ${errorSummary(err)}`);
    process.exit(2);
  }
  await import("dotenv/config");
  const { pool } = await import("../server/db");
  let code = 0;
  try {
    await clearCompanyData(pool, opts);
  } catch (err) {
    if (err instanceof Refusal) {
      console.error(`Refused: ${err.message}`);
      code = 2;
    } else if (err instanceof ReportWriteError) {
      code = 1; // its line, saying whether the run committed, is already printed
    } else {
      console.error(`Failed, rolled back: ${errorSummary(err)}`);
      code = 1;
    }
  }
  await pool.end().catch(() => undefined);
  process.exit(code);
}

// Only when run as a script (npx tsx scripts/clear-company-data.ts), never on import.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}

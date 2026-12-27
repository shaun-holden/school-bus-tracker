import { defineConfig } from "drizzle-kit";

// Q5: only the offline commands run without a database address. They read
// shared/schema.ts and migrations/ and never connect. Every other command
// (push, migrate, pull, studio, anything unknown) still stops here with the
// clear error. There is never a default address.
const OFFLINE_COMMANDS = new Set(["generate", "check", "export", "up"]);
const command = process.argv.slice(2).find((arg) => !arg.startsWith("-"));
const offline = command !== undefined && OFFLINE_COMMANDS.has(command);

if (!process.env.DATABASE_URL && !offline) {
  throw new Error("DATABASE_URL, ensure the database is provisioned");
}

export default defineConfig({
  out: "./migrations",
  schema: "./shared/schema.ts",
  dialect: "postgresql",
  ...(process.env.DATABASE_URL ? { dbCredentials: { url: process.env.DATABASE_URL } } : {}),
});

import { defineConfig } from "drizzle-kit";

// No address of a database: the files are written here and run by src/migrate.ts.
export default defineConfig({ dialect: "postgresql", schema: "./src/schema.ts", out: "./migrations" });

// The lint rules for the whole repository. This package has its own TypeScript 6, because
// typescript-eslint does not work with TypeScript 7. The apps do not use it.

import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

const unusedVariables = {
  args: "all",
  argsIgnorePattern: "^_",
  varsIgnorePattern: "^_",
  caughtErrorsIgnorePattern: "^_",
};

export default defineConfig([
  globalIgnores(["**/dist/", "**/.turbo/", "**/.terraform/", "docs/"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", unusedVariables],
      "no-restricted-syntax": [
        "error",
        { selector: "TSEnumDeclaration", message: "Use a union of string literals instead of an enum." },
      ],
    },
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["apps/*/src/**/*.{ts,mts,cts,tsx}"],
    rules: { "no-console": ["error", { allow: ["warn", "error"] }] },
  },
  {
    files: ["apps/web/**/*.{ts,mts,cts,tsx}"],
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    // The Catalyst kit stays as it was delivered.
    files: ["apps/web/src/components/**/*.tsx"],
    rules: { "prefer-const": "off" },
  },
  {
    // CloudFront runs this file as a plain script and calls its handler by name.
    files: ["infra/web-router.js"],
    languageOptions: { sourceType: "script" },
    rules: { "@typescript-eslint/no-unused-vars": ["error", { ...unusedVariables, varsIgnorePattern: "^handler$" }] },
  },
]);

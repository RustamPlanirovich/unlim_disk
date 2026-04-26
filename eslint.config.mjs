import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import tseslint from "typescript-eslint";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  // Strict TypeScript rules for all TS/TSX source files
  {
    files: ["**/*.ts", "**/*.tsx"],
    extends: [
      ...tseslint.configs.recommended,
    ],
    rules: {
      // Forbid `any` — use `unknown` + type guards instead
      "@typescript-eslint/no-explicit-any": "error",
      // Require explicit return types on exported functions
      "@typescript-eslint/explicit-module-boundary-types": "warn",
      // Disallow non-null assertions (!) without explicit justification
      "@typescript-eslint/no-non-null-assertion": "warn",
      // Ensure catch variables are typed as `unknown`, not `any`
      "@typescript-eslint/use-unknown-in-catch-callback-variable": "error",
      // Require type-safe equality in conditions
      "@typescript-eslint/strict-boolean-expressions": [
        "warn",
        { allowString: true, allowNumber: true, allowNullableObject: true },
      ],
      // Prefer nullish coalescing over || for nullable values
      "@typescript-eslint/prefer-nullish-coalescing": "warn",
      // Prefer optional chaining over explicit null checks
      "@typescript-eslint/prefer-optional-chain": "warn",
      // Disallow unused variables (extends base rule for TS)
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      // Ban unsafe member access on `any` typed values
      "@typescript-eslint/no-unsafe-member-access": "warn",
      "@typescript-eslint/no-unsafe-assignment": "warn",
      "@typescript-eslint/no-unsafe-call": "warn",
      "@typescript-eslint/no-unsafe-return": "warn",
    },
  },
]);

export default eslintConfig;

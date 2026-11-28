import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

const shared = [
  { ignores: ["dist/**", "coverage/**", "**/generated/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
];

export const node = defineConfig(...shared, {
  languageOptions: { globals: globals.node },
});

export const react = defineConfig(...shared, reactHooks.configs.flat.recommended, {
  languageOptions: { globals: globals.browser },
});

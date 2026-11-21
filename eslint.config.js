import globals from "globals";
import pluginJs from "@eslint/js";
import pluginReact from "eslint-plugin-react";
import pluginReactHooks from "eslint-plugin-react-hooks";
import pluginUnusedImports from "eslint-plugin-unused-imports";

export default [
  // Git worktrees of other branches (agent work in progress) are linted in their own checkout, not from here.
  { ignores: [".claude/**", "tests/e2e/.cache/**"] }, // e2e copies functions/ there for the emulator run
  // The Cloud Functions entry point is CommonJS and returns early once it has loaded the one function an instance
  // serves (cold starts, functions/src/lib/entryPoints.js): a top-level return is valid there.
  { files: ["functions/index.js"], languageOptions: { sourceType: "commonjs" } },
  {
    // All app code (App.jsx, main.jsx, lib, hooks, utils too - they used to be skipped). Only the generated shadcn/ui
    // primitives are left out.
    files: ["src/**/*.{js,mjs,cjs,jsx}"],
    ignores: ["src/components/ui/**/*"],
    ...pluginJs.configs.recommended,
    ...pluginReact.configs.flat.recommended,
    languageOptions: {
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: "module",
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    settings: {
      react: {
        version: "detect",
      },
    },
    plugins: {
      react: pluginReact,
      "react-hooks": pluginReactHooks,
      "unused-imports": pluginUnusedImports,
    },
    rules: {
      "no-unused-vars": "off",
      // The spreads above each carry their own `rules`, which this block replaces, so the important ones are listed here.
      "no-undef": "error",
      "react/jsx-no-undef": "error",
      "react/jsx-uses-vars": "error",
      "react/jsx-uses-react": "error",
      "unused-imports/no-unused-imports": "error",
      "unused-imports/no-unused-vars": [
        "warn",
        {
          vars: "all",
          varsIgnorePattern: "^_",
          args: "after-used",
          argsIgnorePattern: "^_",
        },
      ],
      // `import * as Icons from "lucide-react"` pulls ALL ~1500 icons (~700 kB) into the bundle. Import the ones you use.
      "no-restricted-syntax": [
        "error",
        {
          selector: "ImportDeclaration[source.value='lucide-react'] > ImportNamespaceSpecifier",
          message: "Import named icons from lucide-react instead of `import * as` (it defeats tree-shaking).",
        },
      ],
      "react/prop-types": "off",
      "react/react-in-jsx-scope": "off",
      "react/no-unknown-property": [
        "error",
        { ignore: ["cmdk-input-wrapper", "toast-close"] },
      ],
      "react-hooks/rules-of-hooks": "error",
    },
  },
];

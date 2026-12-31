import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import local from "./eslint-rules/no-comments.mjs";

const LOCALE_AWARE_NAVIGATION = [
  {
    name: "next/link",
    message:
      "Use Link from @/i18n/navigation so the link keeps the reader's language.",
  },
  {
    name: "next/navigation",
    importNames: ["useRouter", "usePathname"],
    message:
      "Use useRouter and usePathname from @/i18n/navigation so navigation keeps the reader's language.",
  },
];

const GATEWAY_ONLY = {
  regex: "^(@/services|(\\.\\./)+(services/)?)/?chip(/|$)",
  message:
    "Only src/services/gateway and the CHIP webhook routes may import the CHIP client. Call @/services/gateway instead.",
};

const MAY_IMPORT_CHIP = [
  "src/services/chip/**",
  "src/services/gateway/**",
  "src/app/api/v1/webhooks/chip/**",
];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    plugins: { local },
    rules: {
      "local/no-comments": "error",
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: MAY_IMPORT_CHIP,
    rules: {
      "no-restricted-imports": ["error", { patterns: [GATEWAY_ONLY] }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      ...MAY_IMPORT_CHIP,
      "src/app/admin/**",
      "src/app/api/**",
      "src/app/global-not-found.tsx",
      "src/i18n/**",
      "src/test/**",
      "**/__tests__/**",
    ],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: LOCALE_AWARE_NAVIGATION, patterns: [GATEWAY_ONLY] },
      ],
    },
  },
  {
    files: ["src/lib/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: LOCALE_AWARE_NAVIGATION,
          patterns: [
            GATEWAY_ONLY,
            {
              regex: "^(@/|(\.\./)+)(components|stores|app)(/|$)",
              message:
                "src/lib must not depend on components, stores, or app. Move the shared code into lib instead.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/app/api/**/*.ts"],
    ignores: ["**/__tests__/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "Property[key.name='message'] > MemberExpression[property.name='message'][object.name=/^(e|err|error)$|(Err|Error)$/]",
          message:
            "Don't put an error's message in a response. Use internalErrorResponse() from @/lib/http/internal-error, or write a message for the user.",
        },
        {
          selector:
            "CallExpression[callee.name=/^(errorResponse|respond|fail|err|serverError)$/] > MemberExpression.arguments[property.name='message'][object.name=/^(e|err|error)$|(Err|Error)$/]",
          message:
            "Don't put an error's message in a response. Use internalErrorResponse() from @/lib/http/internal-error, or write a message for the user.",
        },
      ],
    },
  },
  globalIgnores([
    ".claude/**",
    ".cloudflare/**",
    ".next/**",
    ".vinext/**",
    "dist/**",
    "build/**",
    "next-env.d.ts",
    "src/services/supabase/database.types.ts",
    "out/**",
  ]),
]);

export default eslintConfig;

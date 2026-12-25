import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['**/out/**', '**/dist/**', '**/node_modules/**', '**/coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // Passwords and tokens must never reach a log: console is for deliberate, redacted messages only.
      'no-console': ['error', { allow: ['error'] }],
    },
  },
  { files: ['desktop/src/main/**', 'desktop/src/preload/**', 'desktop/scripts/**', 'desktop/*.ts', 'desktop/test/**'], languageOptions: { globals: globals.node } },
  { files: ['desktop/src/renderer/**', 'packages/scrape-worker/src/standalone/public/**'], languageOptions: { globals: globals.browser } },
  { files: ['packages/scrape-worker/docker/**', 'packages/scrape-worker/ci/**'], languageOptions: { globals: globals.node } },
  { files: ['**/*.mjs'], languageOptions: { globals: globals.node } },
)

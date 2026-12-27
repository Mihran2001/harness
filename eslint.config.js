import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  { ignores: ['dist/'] },
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
  },
  {
    files: ['**/*.ts'],
    ignores: ['src/agent.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['@anthropic-ai/*'], message: 'Only src/agent.ts may use the SDK.' }] },
      ],
    },
  },
);

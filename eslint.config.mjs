import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

const typeAwareRules = {
  '@typescript-eslint/no-floating-promises': 'error',
  '@typescript-eslint/no-misused-promises': 'error',
  '@typescript-eslint/switch-exhaustiveness-check': 'error',
};

export default defineConfig(
  {
    ignores: ['dist/**', 'dist-server/**', 'coverage/**', 'node_modules/**'],
  },
  tseslint.configs.base,
  {
    files: [
      'src/**/*.ts',
      'server/**/*.ts',
      'scripts/**/*.ts',
      'vite.config.ts',
      'vitest.config.ts',
    ],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: typeAwareRules,
  },
  {
    files: ['tests/**/*.ts'],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.test.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: typeAwareRules,
  },
);

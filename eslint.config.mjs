import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/**', '.home-lab/**', '.workchoir/**', 'dist/**', 'coverage/**'] },
  {
    files: ['**/*.{js,mjs,cjs}'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.node },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      eqeqeq: ['error', 'smart'],
    },
  },
  {
    files: ['server.mjs', 'lib/**/*.{js,mjs,cjs}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [
        { group: ['**/examples/**', '**/domain-examples/**'], message: 'Keep UI and fixture imports in the example launcher.' }
      ] }],
    },
  },
  { files: ['examples/**/public/**/*.js', 'docs/**/*.js'], languageOptions: { globals: { ...Object.fromEntries(Object.keys(globals.node).map(key => [key, 'off'])), ...globals.browser } } },
];

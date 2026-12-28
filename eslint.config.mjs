export default [
  {
    ignores: ['node_modules/**', 'public/js/vendor/**', 'data/**']
  },
  {
    files: ['server/**/*.js', 'tests/**/*.js', 'scripts/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs'
    },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_|^next$|^req$|^res$|^err$|^e$' }],
      'no-undef': 'off'
    }
  }
];

import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: [
      'dist/**/*',
      'dist-electron/**/*',
      'dev-dist/**/*',
      'node_modules/**/*',
      'android/**/*',
      'release/**/*',
    ],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];

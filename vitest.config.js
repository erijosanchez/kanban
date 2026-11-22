import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/server/**/*.test.js', 'tests/web/**/*.test.js'],
    environment: 'node',
    testTimeout: 15000,
  },
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/domain/**/*.ts', 'src/application/**/*.ts', 'src/infrastructure/**/*.ts'],
      reporter: ['text-summary', 'text'],
      // The pure domain carries the product's correctness; hold it to a high bar.
      thresholds: {
        'src/domain/**/*.ts': { lines: 95, functions: 95, branches: 90, statements: 95 },
      },
    },
  },
});

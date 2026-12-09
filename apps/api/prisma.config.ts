import { defineConfig } from 'prisma/config';

// Prisma only generates TypeScript types and feeds scripts/gen-model.mjs from the
// schema. The data lives in Firestore, so this address is never connected to.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: { url: 'postgresql://unused:unused@localhost:5432/unused' },
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url).href), 'utf8');

// Run `npm run quiz:sync` in worker/ after changing an original.
it.each([
  ['./protocol.ts', '../../../src/lib/quiz-protocol.ts'],
  ['./protocol.ts', '../../../admin/src/lib/quizProtocol.ts'],
  ['../../../src/lib/quiz-client.ts', '../../../admin/src/lib/quizClient.ts'],
  ['../../../src/lib/quiz-pieces.tsx', '../../../admin/src/lib/quizPieces.tsx'],
])('%s and its copy %s are the same', (original, copy) => {
  const body = (path: string) => read(path).replaceAll("'./quiz-protocol'", "'./quizProtocol'");
  expect(body(copy)).toBe(body(original));
});

// Marking typed answers. Exact matches are right, close ones go to the host,
// and nothing is ever guessed.

const NUMBER_WORDS: Record<string, string> = Object.fromEntries(
  ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
    'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'].map((w, i) => [w, String(i)]),
);

/** The same answer typed two ways comes out the same: "The Beatles!" and "beatles". */
export function normalise(text: string): string {
  const words = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/(\d)[,\s](?=\d{2,3}\b)/g, '$1') // 1,00,000 and 1 000 are numbers, not lists
    .replace(/(\d)\.(?=\d)/g, '$1point')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .map((w) => NUMBER_WORDS[w] ?? w);
  if (words.length > 1 && ['the', 'a', 'an'].includes(words[0])) words.shift();
  return words.join(' ');
}

/** Edits to turn one into the other, counting two swapped letters as one. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const digits = (s: string) => (s.match(/\d+/g) ?? []).join(' ');
const tolerance = (length: number) => (length <= 3 ? 0 : length <= 5 ? 1 : length <= 9 ? 2 : 3);

function isClose(given: string, wanted: string): boolean {
  // 1912 is not nearly 1921.
  if (digits(given) !== digits(wanted)) return false;
  if (!/\p{L}/u.test(wanted)) return false;
  if (` ${wanted} `.includes(` ${given} `) || ` ${given} `.includes(` ${wanted} `)) return true;
  const a = given.replaceAll(' ', '');
  const b = wanted.replaceAll(' ', '');
  return Math.abs(a.length - b.length) <= 3 && editDistance(a, b) <= tolerance(b.length);
}

/** true or false when it's clear, null when a person should decide. */
export function markTyped(given: string, answer: string, accept: string[]): boolean | null {
  const mine = normalise(given);
  if (!mine) return false;
  const wanted = [answer, ...accept].map(normalise).filter(Boolean);
  if (wanted.some((w) => w.replaceAll(' ', '') === mine.replaceAll(' ', ''))) return true;
  return wanted.some((w) => isClose(mine, w)) ? null : false;
}

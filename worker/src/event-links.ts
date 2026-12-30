// Links in event descriptions. Admins type [house rules](https://example.com),
// or paste a plain https:// address. Anything that isn't a proper web address
// stays exactly as typed. linkParts is hand-copied in src/lib/event-links.ts;
// event-links.test.ts checks the two agree.

export interface TextPart { text: string; url?: string }

// An address may hold its own brackets, as in wikipedia.org/wiki/Go_(game).
// Small slips are fine: a space before the "(", or a missing https://.
const LINK = /\[([^[\]]+)\][ \t]*\([ \t]*((?:[^\s()]|\([^\s()]*\))+)[ \t]*\)|https?:\/\/(?:[^\s()<>"]|\([^\s()<>"]*\))+/gi;

function webAddress(typed: string): string | null {
  const address = /^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`;
  try {
    const { protocol, hostname } = new URL(address);
    return /^https?:$/.test(protocol) && /[^.]\.[a-z][a-z0-9-]+$/i.test(hostname) ? address : null;
  } catch {
    return null;
  }
}

/** The text in order, split into plain words and links. */
export function linkParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let done = 0;
  for (const match of text.matchAll(LINK)) {
    const [whole, words, typed] = match;
    // The full stop after a pasted address belongs to the sentence.
    const shown = words === undefined ? whole.replace(/[.,!?;:'"\]*_]+$/, '') : whole;
    const url = webAddress(typed ?? shown);
    const label = (words ?? shown).trim();
    if (!url || !label) continue;
    if (match.index > done) parts.push({ text: text.slice(done, match.index) });
    parts.push({ text: label, url });
    done = match.index + shown.length;
  }
  if (done < text.length) parts.push({ text: text.slice(done) });
  return parts;
}

/** For places that can't link words: "house rules (https://example.com)". */
export function spellOutLinks(text: string): string {
  return linkParts(text)
    .map((part) => (part.url && part.url !== part.text ? `${part.text} (${part.url})` : part.text))
    .join('');
}

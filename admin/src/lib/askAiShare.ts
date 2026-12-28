import { formatINR } from '@/lib/currency';

/** Rows listed per answer before it says "…and N more". Fewer when there are several answers. */
const ROW_LIMIT_ONE_ANSWER = 15;
const ROW_LIMIT_MANY_ANSWERS = 5;

export function formatCellValue(col: string, val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (typeof val === 'object') return JSON.stringify(val);

  const lowerCol = col.toLowerCase();
  const num = typeof val === 'number' ? val : (typeof val === 'string' && /^-?\d+(\.\d+)?$/.test(val) ? Number(val) : NaN);
  if (Number.isFinite(num)) {
    if (lowerCol.endsWith('_inr') || lowerCol === 'revenue' || lowerCol === 'income' || lowerCol === 'expense') {
      return formatINR(num);
    }
    if (lowerCol.endsWith('_pct') || lowerCol.includes('rate')) {
      return `${(Math.round(num * 10) / 10).toLocaleString('en-IN')}%`;
    }
    return num.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }
  return String(val);
}

export function humanizeColumn(col: string): string {
  return col
    .replace(/_inr$/i, ' (₹)')
    .replace(/_pct$/i, ' (%)')
    .replace(/_ist$/i, '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

export interface ShareableAnswer {
  question: string;
  answer: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  truncated: boolean;
  /** When the question was asked, so readers know how fresh the numbers are. */
  askedAt?: string;
}

function dayLabel(iso?: string): string {
  return (iso ? new Date(iso) : new Date()).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

function rowLines(a: ShareableAnswer, limit: number): string {
  const [first, ...rest] = a.columns;
  // The value already carries ₹ or %, so the heading doesn't repeat it.
  const heading = (col: string) => humanizeColumn(col).replace(/ \((₹|%)\)$/, '');
  const lines = a.rows.slice(0, limit).map((row, i) => {
    const lead = rest.length > 0
      ? formatCellValue(first, row[first])
      : `${heading(first)}: ${formatCellValue(first, row[first])}`;
    const details = rest.map((col) => `${heading(col)}: ${formatCellValue(col, row[col])}`).join(', ');
    const line = details ? `${lead} — ${details}` : lead;
    return a.rows.length > 1 ? `${i + 1}. ${line}` : line;
  });
  const more = a.rows.length - limit;
  if (more > 0) lines.push(`…and ${more}${a.truncated ? '+' : ''} more`);
  return lines.join('\n');
}

/**
 * The conversation as a plain message: each question with its answer and first
 * rows, plus the date. `whatsapp` keeps bold as *single asterisks*; otherwise
 * it is dropped.
 */
export function buildShareText(answers: ShareableAnswer[], { whatsapp }: { whatsapp: boolean }): string {
  const bold = (s: string) => (whatsapp ? `*${s}*` : s);
  const limit = answers.length > 1 ? ROW_LIMIT_MANY_ANSWERS : ROW_LIMIT_ONE_ANSWER;
  const days = answers.map((a) => dayLabel(a.askedAt));
  const sameDay = new Set(days).size === 1;

  const parts = answers.map((a, i) => {
    const section = [
      bold(a.question.trim()),
      a.answer.trim().replace(/\*\*([^*]+)\*\*/g, (_, s: string) => bold(s)),
    ];
    if (a.rows.length > 0 && a.columns.length > 0) section.push(rowLines(a, limit));
    // A chat picked up again later mixes numbers from different days.
    if (!sameDay) section.push(`BGC data as of ${days[i]}`);
    return section.join('\n\n');
  });
  if (sameDay) parts.push(`BGC data as of ${days[0]}`);
  return parts.join('\n\n');
}

/** Link that opens the saved chat. Only full admins can open it. */
export function buildChatLink(threadId: string): string {
  return `${window.location.origin}/ask?${new URLSearchParams({ thread: threadId }).toString()}`;
}

/** Links much longer than this can be refused, so longer chats are copied instead. */
const WHATSAPP_LINK_LIMIT = 6000;

/** WhatsApp link with the message filled in, or null when the message is too long for one. */
export function whatsappShareUrl(text: string): string | null {
  const url = `https://wa.me/?text=${encodeURIComponent(text)}`;
  return url.length <= WHATSAPP_LINK_LIMIT ? url : null;
}

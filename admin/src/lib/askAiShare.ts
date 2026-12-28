import { formatINR } from '@/lib/currency';

/** Rows listed in a shared message before it says "…and N more". */
const SHARE_ROW_LIMIT = 15;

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

/**
 * The analysis as a plain message: question, answer, the first rows and the
 * date. `whatsapp` keeps bold as *single asterisks*; otherwise it is dropped.
 */
export function buildShareText(a: ShareableAnswer, { whatsapp }: { whatsapp: boolean }): string {
  const bold = (s: string) => (whatsapp ? `*${s}*` : s);
  const parts = [
    bold(a.question.trim()),
    a.answer.trim().replace(/\*\*([^*]+)\*\*/g, (_, s: string) => bold(s)),
  ];

  if (a.rows.length > 0 && a.columns.length > 0) {
    const [first, ...rest] = a.columns;
    // The value already carries ₹ or %, so the heading doesn't repeat it.
    const heading = (col: string) => humanizeColumn(col).replace(/ \((₹|%)\)$/, '');
    const lines = a.rows.slice(0, SHARE_ROW_LIMIT).map((row, i) => {
      const lead = rest.length > 0
        ? formatCellValue(first, row[first])
        : `${heading(first)}: ${formatCellValue(first, row[first])}`;
      const details = rest.map((col) => `${heading(col)}: ${formatCellValue(col, row[col])}`).join(', ');
      const line = details ? `${lead} — ${details}` : lead;
      return a.rows.length > 1 ? `${i + 1}. ${line}` : line;
    });
    const more = a.rows.length - SHARE_ROW_LIMIT;
    if (more > 0) lines.push(`…and ${more}${a.truncated ? '+' : ''} more`);
    parts.push(lines.join('\n'));
  }

  const date = (a.askedAt ? new Date(a.askedAt) : new Date()).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
  parts.push(`BGC data as of ${date}`);
  return parts.join('\n\n');
}

/** Link that opens the saved chat at this answer. Only full admins can open it. */
export function buildAnswerLink(threadId: string, messageId?: string | null): string {
  const params = new URLSearchParams({ thread: threadId });
  if (messageId) params.set('answer', messageId);
  return `${window.location.origin}/ask?${params.toString()}`;
}

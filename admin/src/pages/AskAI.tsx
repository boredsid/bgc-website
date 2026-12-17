import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Sparkles,
  Send,
  BarChart3,
  Table2,
  Download,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  ArrowRight,
  RotateCcw,
  History,
  AlertTriangle,
  Info,
  Loader2,
  ArrowUpDown,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { fetchAdmin, ApiError } from '@/lib/api';
import { formatINR } from '@/lib/currency';
import { cn } from '@/lib/utils';
import { AskAIChart, type AskAIChartSpec } from '@/components/AskAIChart';

export interface AnalyticsBudget {
  model: string;
  reasoning_effort: string;
  utc_day: string;
  neurons_used: number;
  daily_limit: number;
  remaining_neurons: number;
  request_count: number;
  resets_at_utc: string;
  budget_exhausted: boolean;
}

export interface SuggestedAction {
  label: string;
  route: string;
}

export interface ExecutedSqlQuery {
  sql: string;
  purpose: string;
  row_count: number;
  duration_ms: number;
  error?: string;
}

export interface AskResponse {
  kind: 'answer' | 'unsupported';
  answer: string;
  assumptions: string[];
  suggested_actions: SuggestedAction[];
  sql_queries: ExecutedSqlQuery[];
  rows: Array<Record<string, unknown>>;
  columns: string[];
  row_count: number;
  truncated: boolean;
  chart: AskAIChartSpec | null;
  usage: {
    input_tokens: number;
    output_tokens: number;
    neurons_used: number;
    duration_ms: number;
  };
  budget: AnalyticsBudget;
}

interface HistoryLogItem {
  id: string;
  admin_email: string;
  question: string;
  status: string;
  neurons_used: number;
  duration_ms: number;
  created_at: string;
}

interface ThreadTurn {
  id: string;
  question: string;
  loading?: boolean;
  error?: string;
  budgetExceeded?: boolean;
  response?: AskResponse;
}

const STARTER_PROMPTS = [
  'Who are our top 15 most regular attendees?',
  'Monthly income vs expenses over the last 6 months',
  'Past event turnout and fill rate by Bangalore area',
  'Active paying Guild Path members by tier',
  'Checkout drop-off funnel across events',
  'Which board games are currently lent out longest?',
];

function formatCellValue(col: string, val: unknown): string {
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

function humanizeColumn(col: string): string {
  return col
    .replace(/_inr$/i, ' (₹)')
    .replace(/_pct$/i, ' (%)')
    .replace(/_ist$/i, '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

function downloadRowsAsCsv(columns: string[], rows: Array<Record<string, unknown>>, filenameBase: string) {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = columns.map(esc).join(',');
  const lines = rows.map((row) => columns.map((c) => esc(row[c])).join(','));
  const csv = [header, ...lines].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const slug = filenameBase.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'analytics';
  a.download = `bgc-${slug}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Lightweight safe inline renderer for bold (**text**) and bullet lines.
 */
function FormattedAnswer({ text }: { text: string }) {
  const lines = text.split('\n');
  const renderBold = (line: string) => {
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    return parts.map((part, idx) => {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        return <strong key={idx} className="font-bold text-[#1A1A1A]">{part.slice(2, -2)}</strong>;
      }
      return <span key={idx}>{part}</span>;
    });
  };

  return (
    <div className="space-y-2 text-[15px] leading-[1.6] text-[#2B2620]">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return null;
        const bulletMatch = line.match(/^[-*•]\s+(.*)$/);
        if (bulletMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-1">
              <span className="mt-2 w-1.5 h-1.5 rounded-full bg-[#F47B20] shrink-0" />
              <span>{renderBold(bulletMatch[1])}</span>
            </div>
          );
        }
        return <p key={idx}>{renderBold(line)}</p>;
      })}
    </div>
  );
}

function ResultsDataTable({
  columns,
  rows,
}: {
  columns: string[];
  rows: Array<Record<string, unknown>>;
}) {
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const sortedRows = useMemo(() => {
    if (!sortCol) return rows;
    return [...rows].sort((a, b) => {
      const av = a[sortCol];
      const bv = b[sortCol];
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      const an = Number(av);
      const bn = Number(bv);
      const cmp = Number.isFinite(an) && Number.isFinite(bn)
        ? an - bn
        : String(av).localeCompare(String(bv), undefined, { numeric: true });
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [rows, sortCol, sortDir]);

  function toggleSort(col: string) {
    if (sortCol === col) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir('desc');
    }
  }

  return (
    <div className="overflow-x-auto rounded-[10px] border border-[#E8DECF]">
      <table className="w-full text-left border-collapse text-[14px]">
        <thead className="bg-[#F5EFE5] text-[#5E574C] text-[12px] uppercase tracking-wide">
          <tr>
            {columns.map((col) => (
              <th key={col} className="px-3 py-2.5 font-semibold whitespace-nowrap">
                <button
                  type="button"
                  onClick={() => toggleSort(col)}
                  className="inline-flex items-center gap-1 hover:text-[#1A1A1A] cursor-pointer"
                >
                  <span>{humanizeColumn(col)}</span>
                  <ArrowUpDown className="h-3 w-3 opacity-60" />
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[#EFE6D8] bg-white">
          {sortedRows.slice(0, 100).map((row, rowIdx) => (
            <tr key={rowIdx} className="hover:bg-[#FFFBF6]">
              {columns.map((col) => (
                <td key={col} className="px-3 py-2.5 text-[#1A1A1A] whitespace-nowrap tabular-nums">
                  {formatCellValue(col, row[col])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {sortedRows.length > 100 && (
        <div className="px-3 py-2 bg-[#FBF7F1] border-t border-[#E8DECF] text-[12px] text-[#5E574C]">
          Showing first 100 of {sortedRows.length} rows — use Export CSV to download all rows.
        </div>
      )}
    </div>
  );
}

function TurnCard({
  turn,
  onRetry,
}: {
  turn: ThreadTurn;
  onRetry: (question: string) => void;
}) {
  const navigate = useNavigate();
  const res = turn.response;
  const hasVisualChart = Boolean(res?.chart && res.chart.type !== 'table' && res.rows.length > 0);
  const [viewMode, setViewMode] = useState<'chart' | 'table'>(hasVisualChart ? 'chart' : 'table');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  useEffect(() => {
    setViewMode(hasVisualChart ? 'chart' : 'table');
  }, [hasVisualChart]);

  async function copySql(sql: string, idx: number) {
    try {
      await navigator.clipboard.writeText(sql);
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx(null), 1500);
    } catch {
      toast.error('Could not copy SQL');
    }
  }

  return (
    <div className="space-y-3">
      {/* User question */}
      <div className="flex justify-end">
        <div className="max-w-[90%] sm:max-w-[78%] rounded-[14px] rounded-br-[4px] bg-[#1A1A1A] text-white px-4 py-3 text-[15px] leading-snug">
          {turn.question}
        </div>
      </div>

      {/* Assistant response */}
      {turn.loading && (
        <div className="rounded-[14px] bg-white border border-[#E8DECF] p-4 sm:p-5 flex items-center gap-3 text-[15px] text-[#5E574C]">
          <Loader2 className="h-4 w-4 animate-spin text-[#F47B20] shrink-0" />
          <span>Analyzing your question and querying BGC data…</span>
        </div>
      )}

      {turn.error && !turn.loading && (
        <div
          className={cn(
            'rounded-[14px] border p-4 sm:p-5 space-y-3',
            turn.budgetExceeded
              ? 'bg-[#FFF4EA] border-[#F4C9A3]'
              : 'bg-[#FFF5F5] border-[#F5C2C7]',
          )}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-5 w-5 text-[#9A3F05] shrink-0 mt-0.5" />
            <p className="text-[15px] text-[#1A1A1A]">{turn.error}</p>
          </div>
          {!turn.budgetExceeded && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onRetry(turn.question)}
              className="min-h-[40px]"
            >
              <RotateCcw className="h-4 w-4 mr-1.5" />
              Try again
            </Button>
          )}
        </div>
      )}

      {res && !turn.loading && (
        <div className="rounded-[14px] bg-white border border-[#E8DECF] p-4 sm:p-5 space-y-4">
          {res.kind === 'unsupported' && (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#FFF4EA] border border-[#F4C9A3] text-[#9A3F05] text-[12px] font-bold">
              <Info className="h-3.5 w-3.5" />
              Read-only analytics
            </div>
          )}

          <FormattedAnswer text={res.answer} />

          {/* Touch-friendly navigation buttons when Ask AI declines a write/operational request */}
          {res.suggested_actions.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2.5 pt-1">
              {res.suggested_actions.map((action, idx) => (
                <Button
                  key={action.route}
                  type="button"
                  variant={idx === 0 ? 'default' : 'outline'}
                  onClick={() => navigate(action.route)}
                  className={cn(
                    'min-h-[44px] w-full sm:w-auto px-4 text-[15px] font-bold justify-between sm:justify-center gap-2 rounded-[10px]',
                    idx === 0
                      ? 'bg-[#F47B20] hover:bg-[#DF6A12] text-[#1A1A1A]'
                      : 'border-[#CDBFA9] bg-[#FBF7F1] hover:bg-[#F5EFE5] text-[#1A1A1A]',
                  )}
                >
                  <span>{action.label}</span>
                  <ArrowRight className="h-4 w-4 shrink-0" />
                </Button>
              ))}
            </div>
          )}

          {/* Chart / Table area */}
          {res.rows.length > 0 && (
            <div className="space-y-3 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {hasVisualChart ? (
                  <div className="inline-flex rounded-[9px] bg-[#F5EFE5] p-1 border border-[#E8DECF]">
                    <button
                      type="button"
                      onClick={() => setViewMode('chart')}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] text-[13px] font-semibold transition-colors cursor-pointer min-h-[34px]',
                        viewMode === 'chart'
                          ? 'bg-white text-[#1A1A1A] shadow-xs'
                          : 'text-[#5E574C] hover:text-[#1A1A1A]',
                      )}
                    >
                      <BarChart3 className="h-4 w-4" />
                      Chart
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('table')}
                      className={cn(
                        'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] text-[13px] font-semibold transition-colors cursor-pointer min-h-[34px]',
                        viewMode === 'table'
                          ? 'bg-white text-[#1A1A1A] shadow-xs'
                          : 'text-[#5E574C] hover:text-[#1A1A1A]',
                      )}
                    >
                      <Table2 className="h-4 w-4" />
                      Table ({res.row_count}{res.truncated ? '+' : ''})
                    </button>
                  </div>
                ) : (
                  <span className="text-[13px] font-semibold text-[#5E574C]">
                    {res.row_count}{res.truncated ? '+' : ''} {res.row_count === 1 ? 'row' : 'rows'}
                  </span>
                )}

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => downloadRowsAsCsv(res.columns, res.rows, res.chart?.title || turn.question)}
                  className="min-h-[36px] text-[13px] border-[#E3D8C6]"
                >
                  <Download className="h-3.5 w-3.5 mr-1.5" />
                  Export CSV
                </Button>
              </div>

              {viewMode === 'chart' && res.chart ? (
                <div className="rounded-[12px] bg-[#FFFDF9] border border-[#EFE6D8] p-3 sm:p-4">
                  <AskAIChart chart={res.chart} rows={res.rows} />
                </div>
              ) : (
                <ResultsDataTable columns={res.columns} rows={res.rows} />
              )}

              {res.truncated && (
                <p className="text-[12px] text-[#9A3F05] bg-[#FFF4EA] border border-[#F4C9A3] rounded-[8px] px-3 py-1.5">
                  Results capped at 500 rows. Ask a more specific date range or filter to narrow down.
                </p>
              )}
            </div>
          )}

          {/* Collapsible SQL & Assumptions strip */}
          {(res.assumptions.length > 0 || res.sql_queries.length > 0) && (
            <div className="pt-2 border-t border-[#EFE6D8]">
              <button
                type="button"
                onClick={() => setDetailsOpen((o) => !o)}
                className="w-full flex items-center justify-between gap-2 text-[13px] font-semibold text-[#5E574C] hover:text-[#1A1A1A] py-1 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <span>SQL &amp; assumptions</span>
                  <span className="text-[12px] font-normal text-[#7A7165]">
                    · {res.usage.neurons_used.toLocaleString('en-IN')} neurons · {(res.usage.duration_ms / 1000).toFixed(1)}s
                  </span>
                </span>
                {detailsOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>

              {detailsOpen && (
                <div className="mt-2.5 space-y-3">
                  {res.assumptions.length > 0 && (
                    <div className="rounded-[10px] bg-[#FBF7F1] border border-[#EFE6D8] p-3 space-y-1">
                      <div className="text-[12px] font-bold uppercase tracking-wide text-[#5E574C]">
                        Assumptions &amp; filters
                      </div>
                      <ul className="list-disc pl-4 space-y-1 text-[13px] text-[#3B362F]">
                        {res.assumptions.map((a, idx) => (
                          <li key={idx}>{a}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {res.sql_queries.map((q, idx) => (
                    <div
                      key={idx}
                      className="rounded-[10px] bg-[#1A1A1A] text-[#F5EFE5] p-3 space-y-2 text-[12px]"
                    >
                      <div className="flex items-center justify-between gap-2 text-[#CDBFA9]">
                        <span className="truncate font-medium">
                          {q.purpose || `Query ${idx + 1}`}
                          {q.error ? ' (retried)' : ` · ${q.row_count} rows · ${q.duration_ms}ms`}
                        </span>
                        <button
                          type="button"
                          onClick={() => copySql(q.sql, idx)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/10 hover:bg-white/20 text-white shrink-0 cursor-pointer"
                        >
                          {copiedIdx === idx ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                          <span>{copiedIdx === idx ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                      <pre className="overflow-x-auto font-mono whitespace-pre-wrap break-words text-[12px] leading-relaxed">
                        {q.sql}
                      </pre>
                      {q.error && (
                        <div className="text-[#FFD166] text-[12px]">Error: {q.error}</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Subtle neuron footer on unsupported responses */}
          {res.assumptions.length === 0 && res.sql_queries.length === 0 && (
            <div className="pt-1 text-[12px] text-[#7A7165]">
              {res.usage.neurons_used.toLocaleString('en-IN')} neurons · {(res.usage.duration_ms / 1000).toFixed(1)}s
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function AskAI() {
  const [budget, setBudget] = useState<AnalyticsBudget | null>(null);
  const [aiConfigured, setAiConfigured] = useState(true);
  const [turns, setTurns] = useState<ThreadTurn[]>([]);
  const [input, setInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<HistoryLogItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    fetchAdmin<{ budget: AnalyticsBudget; ai_configured: boolean }>('/api/admin/analytics/budget')
      .then((data) => {
        setBudget(data.budget);
        setAiConfigured(data.ai_configured);
      })
      .catch(() => {
        // Non-fatal: budget badge simply stays hidden until first response.
      });
  }, []);

  useEffect(() => {
    if (turns.length > 0 && typeof bottomRef.current?.scrollIntoView === 'function') {
      bottomRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [turns]);

  async function openHistory() {
    setHistoryOpen(true);
    setHistoryLoading(true);
    try {
      const res = await fetchAdmin<{ history: HistoryLogItem[] }>('/api/admin/analytics/history?limit=25');
      setHistoryItems(res.history ?? []);
    } catch {
      toast.error('Could not load recent questions');
    } finally {
      setHistoryLoading(false);
    }
  }

  async function submitQuestion(rawQuestion: string) {
    const q = rawQuestion.trim();
    if (!q || submitting) return;
    if (budget?.budget_exhausted) {
      toast.error('Daily Ask AI limit reached. Resets at 5:30 AM IST.');
      return;
    }

    const turnId = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const priorHistory = turns
      .filter((t) => t.response && t.response.kind === 'answer')
      .slice(-4)
      .map((t) => ({
        question: t.question,
        sql: [...(t.response?.sql_queries ?? [])].reverse().find((s) => !s.error)?.sql ?? null,
        answer: t.response?.answer ?? '',
      }));

    setInput('');
    setSubmitting(true);
    setTurns((prev) => [...prev, { id: turnId, question: q, loading: true }]);

    try {
      const data = await fetchAdmin<AskResponse>('/api/admin/analytics/ask', {
        method: 'POST',
        body: JSON.stringify({ question: q, history: priorHistory }),
      });

      setBudget(data.budget);
      setTurns((prev) =>
        prev.map((t) => (t.id === turnId ? { ...t, loading: false, response: data } : t)),
      );
    } catch (err) {
      let message = 'Something went wrong running that analytics question.';
      let budgetExceeded = false;
      if (err instanceof ApiError) {
        message = err.message;
        if (err.status === 429) budgetExceeded = true;
        const payload = err.data as { budget?: AnalyticsBudget } | null;
        if (payload?.budget) setBudget(payload.budget);
      }
      setTurns((prev) =>
        prev.map((t) =>
          t.id === turnId ? { ...t, loading: false, error: message, budgetExceeded } : t,
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  const remainingPct = budget && budget.daily_limit > 0
    ? Math.max(0, Math.min(100, Math.round((budget.remaining_neurons / budget.daily_limit) * 100)))
    : 100;

  const budgetTone = budget?.budget_exhausted
    ? 'bg-[#FFF5F5] border-[#F5C2C7] text-[#9B1C1C]'
    : remainingPct <= 20
      ? 'bg-[#FFF4EA] border-[#F4C9A3] text-[#9A3F05]'
      : 'bg-white border-[#E8DECF] text-[#3B362F]';

  return (
    <div className="flex flex-col min-h-[calc(100dvh-9rem)] lg:min-h-[calc(100dvh-5rem)]">
      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 pb-5 border-b border-[#E8DECF]">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-[9px] bg-[#FFF4EA] border border-[#F4C9A3] text-[#F47B20] inline-flex items-center justify-center">
              <Sparkles className="h-4 w-4" />
            </span>
            <h1 className="sg text-[28px] sm:text-[30px] font-bold text-[#1A1A1A] leading-tight">
              Ask AI
            </h1>
          </div>
          <p className="text-[14px] text-[#5E574C]">
            Read-only analytics across events, bookings, Guild Path, finance &amp; games.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {budget && (
            <div
              className={cn('rounded-[10px] border px-3 py-2 text-[13px] space-y-1 min-w-[210px]', budgetTone)}
              title="Free Workers AI daily limit resets at 00:00 UTC (5:30 AM IST)"
            >
              <div className="flex items-center justify-between gap-3 font-semibold tabular-nums">
                <span>{budget.remaining_neurons.toLocaleString('en-IN')} / {budget.daily_limit.toLocaleString('en-IN')} neurons</span>
                <span className="text-[11px] opacity-80">{remainingPct}%</span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-black/10 overflow-hidden">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    budget.budget_exhausted
                      ? 'bg-[#DC2626]'
                      : remainingPct <= 20
                        ? 'bg-[#F47B20]'
                        : 'bg-[#4A9B8E]',
                  )}
                  style={{ width: `${remainingPct}%` }}
                />
              </div>
              <div className="text-[11px] opacity-75">Resets daily at 5:30 AM IST</div>
            </div>
          )}

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={openHistory}
              className="min-h-[40px] border-[#E3D8C6] bg-white"
            >
              <History className="h-4 w-4 mr-1.5" />
              Recent
            </Button>
            {turns.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setTurns([])}
                disabled={submitting}
                className="min-h-[40px] border-[#E3D8C6] bg-white"
              >
                <RotateCcw className="h-4 w-4 mr-1.5" />
                New chat
              </Button>
            )}
          </div>
        </div>
      </header>

      {!aiConfigured && (
        <div className="mt-4 rounded-[12px] bg-[#FFF4EA] border border-[#F4C9A3] p-4 text-[14px] text-[#9A3F05]">
          Workers AI is not attached in this environment yet. Deploy the Worker with the <code>[ai]</code> binding to enable live queries.
        </div>
      )}

      {/* Main conversation or starter state */}
      <div className="flex-1 py-6 space-y-6">
        {turns.length === 0 ? (
          <div className="space-y-4">
            <div className="text-[14px] font-semibold text-[#5E574C]">
              Try asking about your data
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={submitting || Boolean(budget?.budget_exhausted)}
                  onClick={() => void submitQuestion(prompt)}
                  className="text-left rounded-[12px] bg-white border border-[#E8DECF] hover:border-[#F47B20] hover:bg-[#FFFBF6] px-4 py-3.5 text-[15px] text-[#1A1A1A] font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-h-[52px]"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {turns.map((turn) => (
              <TurnCard
                key={turn.id}
                turn={turn}
                onRetry={(q) => void submitQuestion(q)}
              />
            ))}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Sticky composer */}
      <div className="sticky bottom-0 pt-3 pb-1 bg-[#FFF8F0]/95 backdrop-blur-xs border-t border-[#E8DECF]">
        {budget?.budget_exhausted && (
          <div className="mb-2.5 rounded-[10px] bg-[#FFF4EA] border border-[#F4C9A3] px-3.5 py-2.5 text-[13px] text-[#9A3F05] font-medium">
            Daily free AI neuron limit reached. Resets at 5:30 AM IST (00:00 UTC).
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitQuestion(input);
          }}
          className="flex items-end gap-2"
        >
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submitQuestion(input);
              }
            }}
            rows={1}
            disabled={submitting || Boolean(budget?.budget_exhausted)}
            placeholder={
              budget?.budget_exhausted
                ? 'Daily Ask AI limit reached — resets at 5:30 AM IST'
                : 'Ask a question about events, turnout, Guild Path, revenue, or games…'
            }
            aria-label="Ask an analytics question"
            className="flex-1 min-h-[48px] max-h-[140px] resize-y rounded-[12px] border border-[#CDBFA9] bg-white px-3.5 py-3 text-[16px] text-[#1A1A1A] placeholder:text-[#7A7165] focus:outline-none focus:ring-2 focus:ring-[#F47B20] disabled:opacity-60"
          />
          <Button
            type="submit"
            disabled={submitting || !input.trim() || Boolean(budget?.budget_exhausted)}
            aria-label="Send question"
            className="min-h-[48px] px-4 rounded-[12px] bg-[#F47B20] hover:bg-[#DF6A12] text-[#1A1A1A] font-bold shrink-0"
          >
            {submitting ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
          </Button>
        </form>
      </div>

      {/* Recent questions drawer */}
      <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
        <SheetContent side="right" className="w-full sm:max-w-md bg-[#FFF8F0] overflow-y-auto">
          <SheetHeader>
            <SheetTitle className="sg text-[20px]">Recent questions</SheetTitle>
          </SheetHeader>
          <div className="mt-4 space-y-2.5">
            {historyLoading ? (
              <div className="text-[14px] text-[#5E574C] py-6 text-center">Loading history…</div>
            ) : historyItems.length === 0 ? (
              <div className="text-[14px] text-[#5E574C] py-6 text-center">
                No Ask AI questions yet.
              </div>
            ) : (
              historyItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={submitting || Boolean(budget?.budget_exhausted)}
                  onClick={() => {
                    setHistoryOpen(false);
                    void submitQuestion(item.question);
                  }}
                  className="w-full text-left rounded-[12px] bg-white border border-[#E8DECF] hover:border-[#F47B20] p-3.5 space-y-1 cursor-pointer disabled:opacity-50"
                >
                  <div className="text-[14px] font-medium text-[#1A1A1A]">{item.question}</div>
                  <div className="text-[12px] text-[#7A7165]">
                    {item.neurons_used.toLocaleString('en-IN')} neurons · {new Date(item.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                  </div>
                </button>
              ))
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

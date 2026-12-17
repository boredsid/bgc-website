import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  AreaChart,
  Area,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { formatINR } from '@/lib/currency';

export type AskAIChartType = 'kpi' | 'bar' | 'horizontal_bar' | 'line' | 'area' | 'pie' | 'table';
export type AskAIValueFormat = 'inr' | 'int' | 'decimal' | 'pct';

export interface AskAIChartSeries {
  key: string;
  label: string;
  format: AskAIValueFormat;
}

export interface AskAIChartSpec {
  type: AskAIChartType;
  title: string;
  xKey: string;
  yKeys: AskAIChartSeries[];
  stacked?: boolean;
}

const PALETTE = [
  '#F47B20', // BGC Orange Energy
  '#4A9B8E', // BGC Teal
  '#2A6F97', // Deep Slate Blue
  '#D99B00', // Warm Ochre
  '#C8553D', // Terracotta
  '#7D5BA6', // Plum
];

export function formatMetricValue(raw: unknown, format: AskAIValueFormat): string {
  if (raw === null || raw === undefined || raw === '') return '—';
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return String(raw);

  if (format === 'inr') {
    return formatINR(num);
  }
  if (format === 'pct') {
    const rounded = Math.round(num * 10) / 10;
    return `${rounded.toLocaleString('en-IN')}%`;
  }
  if (format === 'decimal') {
    return num.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }
  return Math.round(num).toLocaleString('en-IN');
}

function formatAxisTick(val: unknown, format: AskAIValueFormat): string {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return String(val ?? '');
  if (format === 'pct') return `${num}%`;
  if (format === 'inr') {
    if (Math.abs(num) >= 100_000) return `₹${(num / 100_000).toFixed(1)}L`;
    if (Math.abs(num) >= 1_000) return `₹${(num / 1_000).toFixed(num % 1_000 === 0 ? 0 : 1)}k`;
    return `₹${num}`;
  }
  if (Math.abs(num) >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

function truncateLabel(val: unknown, maxLen = 22): string {
  const s = val === null || val === undefined ? '—' : String(val);
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function prepareData(
  rows: Array<Record<string, unknown>>,
  xKey: string,
  yKeys: AskAIChartSeries[],
): Array<Record<string, unknown>> {
  return rows.map((row) => {
    const out: Record<string, unknown> = { ...row };
    if (xKey) {
      const xVal = row[xKey];
      out[xKey] = xVal === null || xVal === undefined || xVal === '' ? 'Unspecified' : String(xVal);
    }
    for (const y of yKeys) {
      const v = row[y.key];
      const n = typeof v === 'number' ? v : (v === null || v === undefined || v === '' ? 0 : Number(v));
      out[y.key] = Number.isFinite(n) ? n : 0;
    }
    return out;
  });
}

interface Props {
  chart: AskAIChartSpec;
  rows: Array<Record<string, unknown>>;
}

export function AskAIChart({ chart, rows }: Props) {
  if (!rows.length || chart.type === 'table') return null;

  // KPI cards (1-row summary metrics)
  if (chart.type === 'kpi') {
    const firstRow = rows[0] ?? {};
    const metrics = chart.yKeys.slice(0, 4);
    if (metrics.length === 0) return null;

    return (
      <div className="space-y-2.5">
        {chart.title && (
          <h3 className="sg text-[16px] font-bold text-[#1A1A1A]">{chart.title}</h3>
        )}
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
          {metrics.map((m, idx) => (
            <div
              key={m.key}
              className="rounded-[12px] bg-[#FBF7F1] border border-[#E8DECF] p-4 flex flex-col justify-between gap-1"
            >
              <span className="text-[13px] font-semibold text-[#5E574C]">{m.label}</span>
              <span
                className="sg text-[28px] font-bold leading-tight"
                style={{ color: idx === 0 ? '#1A1A1A' : '#3B362F' }}
              >
                {formatMetricValue(firstRow[m.key], m.format)}
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const data = prepareData(rows, chart.xKey, chart.yKeys);
  const primaryFormat = chart.yKeys[0]?.format ?? 'int';
  const seriesByKey = new Map(chart.yKeys.map((s) => [s.key, s]));

  const tooltipFormatter = (value: unknown, name: unknown, item: { dataKey?: unknown }) => {
    const dataKey = typeof item?.dataKey === 'string' ? item.dataKey : '';
    const series = seriesByKey.get(dataKey);
    return [formatMetricValue(value, series?.format ?? primaryFormat), series?.label ?? String(name ?? '')];
  };

  if (chart.type === 'pie') {
    const series = chart.yKeys[0];
    if (!series) return null;
    const total = data.reduce((acc, row) => acc + (Number(row[series.key]) || 0), 0);

    return (
      <div className="space-y-3">
        {chart.title && (
          <h3 className="sg text-[16px] font-bold text-[#1A1A1A]">{chart.title}</h3>
        )}
        <div className="grid gap-4 sm:grid-cols-[minmax(0,260px)_1fr] items-center">
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={data}
                  dataKey={series.key}
                  nameKey={chart.xKey}
                  cx="50%"
                  cy="50%"
                  innerRadius={54}
                  outerRadius={92}
                  paddingAngle={2}
                >
                  {data.map((_, i) => (
                    <Cell key={i} fill={PALETTE[i % PALETTE.length]} />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(v: unknown) => [formatMetricValue(v, series.format), series.label]}
                  contentStyle={{
                    borderRadius: 10,
                    border: '1px solid #E8DECF',
                    backgroundColor: '#FFFFFF',
                    fontSize: 13,
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <ul className="space-y-2 text-[14px]">
            {data.map((row, i) => {
              const val = Number(row[series.key]) || 0;
              const share = total > 0 ? Math.round((val / total) * 1000) / 10 : 0;
              return (
                <li key={i} className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <span
                      className="w-3 h-3 rounded-full shrink-0"
                      style={{ backgroundColor: PALETTE[i % PALETTE.length] }}
                    />
                    <span className="truncate text-[#1A1A1A] font-medium">{String(row[chart.xKey])}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-[#5E574C] font-semibold">
                    {formatMetricValue(val, series.format)} ({share}%)
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    );
  }

  if (chart.type === 'horizontal_bar') {
    const sliced = data.slice(0, 25);
    const chartHeight = Math.max(220, Math.min(680, sliced.length * 36 + 52));

    return (
      <div className="space-y-2">
        {chart.title && (
          <h3 className="sg text-[16px] font-bold text-[#1A1A1A]">{chart.title}</h3>
        )}
        <div style={{ height: chartHeight }} className="w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={sliced}
              layout="vertical"
              margin={{ top: 8, right: 20, bottom: 8, left: 8 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#EFE6D8" horizontal={false} />
              <XAxis
                type="number"
                tick={{ fontSize: 12, fill: '#5E574C' }}
                tickFormatter={(v) => formatAxisTick(v, primaryFormat)}
                axisLine={{ stroke: '#E8DECF' }}
                tickLine={false}
              />
              <YAxis
                type="category"
                dataKey={chart.xKey}
                width={136}
                tick={{ fontSize: 12, fill: '#1A1A1A' }}
                tickFormatter={(v) => truncateLabel(v, 20)}
                axisLine={{ stroke: '#E8DECF' }}
                tickLine={false}
              />
              <Tooltip
                formatter={tooltipFormatter as never}
                contentStyle={{
                  borderRadius: 10,
                  border: '1px solid #E8DECF',
                  backgroundColor: '#FFFFFF',
                  fontSize: 13,
                }}
              />
              {chart.yKeys.length > 1 && <Legend wrapperStyle={{ fontSize: 13 }} />}
              {chart.yKeys.map((series, idx) => (
                <Bar
                  key={series.key}
                  dataKey={series.key}
                  name={series.label}
                  fill={PALETTE[idx % PALETTE.length]}
                  stackId={chart.stacked ? 'stack' : undefined}
                  radius={[0, 6, 6, 0]}
                  maxBarSize={24}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
        {data.length > 25 && (
          <p className="text-[12px] text-[#5E574C]">
            Showing top 25 of {data.length} rows in chart — switch to Table to inspect all rows.
          </p>
        )}
      </div>
    );
  }

  if (chart.type === 'line' || chart.type === 'area') {
    const ChartComp = chart.type === 'area' ? AreaChart : LineChart;
    return (
      <div className="space-y-2">
        {chart.title && (
          <h3 className="sg text-[16px] font-bold text-[#1A1A1A]">{chart.title}</h3>
        )}
        <div className="h-[280px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ChartComp data={data} margin={{ top: 10, right: 16, bottom: 8, left: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#EFE6D8" vertical={false} />
              <XAxis
                dataKey={chart.xKey}
                tick={{ fontSize: 12, fill: '#5E574C' }}
                tickFormatter={(v) => truncateLabel(v, 16)}
                axisLine={{ stroke: '#E8DECF' }}
                tickLine={false}
              />
              <YAxis
                tick={{ fontSize: 12, fill: '#5E574C' }}
                tickFormatter={(v) => formatAxisTick(v, primaryFormat)}
                axisLine={false}
                tickLine={false}
                width={58}
              />
              <Tooltip
                formatter={tooltipFormatter as never}
                contentStyle={{
                  borderRadius: 10,
                  border: '1px solid #E8DECF',
                  backgroundColor: '#FFFFFF',
                  fontSize: 13,
                }}
              />
              {chart.yKeys.length > 1 && <Legend wrapperStyle={{ fontSize: 13 }} />}
              {chart.yKeys.map((series, idx) =>
                chart.type === 'area' ? (
                  <Area
                    key={series.key}
                    type="monotone"
                    dataKey={series.key}
                    name={series.label}
                    stroke={PALETTE[idx % PALETTE.length]}
                    fill={PALETTE[idx % PALETTE.length]}
                    fillOpacity={0.18}
                    strokeWidth={2.5}
                    stackId={chart.stacked ? 'stack' : undefined}
                  />
                ) : (
                  <Line
                    key={series.key}
                    type="monotone"
                    dataKey={series.key}
                    name={series.label}
                    stroke={PALETTE[idx % PALETTE.length]}
                    strokeWidth={2.5}
                    dot={{ r: 3.5 }}
                    activeDot={{ r: 5 }}
                  />
                ),
              )}
            </ChartComp>
          </ResponsiveContainer>
        </div>
      </div>
    );
  }

  // Default: vertical bar chart
  const sliced = data.slice(0, 30);
  return (
    <div className="space-y-2">
      {chart.title && (
        <h3 className="sg text-[16px] font-bold text-[#1A1A1A]">{chart.title}</h3>
      )}
      <div className="h-[280px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={sliced} margin={{ top: 10, right: 16, bottom: 8, left: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#EFE6D8" vertical={false} />
            <XAxis
              dataKey={chart.xKey}
              tick={{ fontSize: 12, fill: '#5E574C' }}
              tickFormatter={(v) => truncateLabel(v, 16)}
              axisLine={{ stroke: '#E8DECF' }}
              tickLine={false}
            />
            <YAxis
              tick={{ fontSize: 12, fill: '#5E574C' }}
              tickFormatter={(v) => formatAxisTick(v, primaryFormat)}
              axisLine={false}
              tickLine={false}
              width={58}
            />
            <Tooltip
              formatter={tooltipFormatter as never}
              contentStyle={{
                borderRadius: 10,
                border: '1px solid #E8DECF',
                backgroundColor: '#FFFFFF',
                fontSize: 13,
              }}
            />
            {chart.yKeys.length > 1 && <Legend wrapperStyle={{ fontSize: 13 }} />}
            {chart.yKeys.map((series, idx) => (
              <Bar
                key={series.key}
                dataKey={series.key}
                name={series.label}
                fill={PALETTE[idx % PALETTE.length]}
                stackId={chart.stacked ? 'stack' : undefined}
                radius={[6, 6, 0, 0]}
                maxBarSize={44}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      {data.length > 30 && (
        <p className="text-[12px] text-[#5E574C]">
          Showing first 30 of {data.length} rows in chart — switch to Table to inspect all rows.
        </p>
      )}
    </div>
  );
}

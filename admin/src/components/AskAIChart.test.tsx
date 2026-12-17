import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AskAIChart, formatMetricValue } from './AskAIChart';

describe('AskAIChart', () => {
  it('formats INR, percentage, integer, and decimal values using Indian locale', () => {
    expect(formatMetricValue(125000, 'inr')).toContain('1,25,000');
    expect(formatMetricValue(84.56, 'pct')).toBe('84.6%');
    expect(formatMetricValue(1234, 'int')).toBe('1,234');
    expect(formatMetricValue(null, 'inr')).toBe('—');
  });

  it('renders KPI stat cards with formatted metrics', () => {
    render(
      <AskAIChart
        chart={{
          type: 'kpi',
          title: 'Active Guild Path',
          xKey: '',
          yKeys: [
            { key: 'members', label: 'Paying Members', format: 'int' },
            { key: 'mrr_inr', label: 'Revenue', format: 'inr' },
          ],
        }}
        rows={[{ members: 48, mrr_inr: 120000 }]}
      />,
    );

    expect(screen.getByText('Active Guild Path')).toBeInTheDocument();
    expect(screen.getByText('Paying Members')).toBeInTheDocument();
    expect(screen.getByText('48')).toBeInTheDocument();
    expect(screen.getByText('Revenue')).toBeInTheDocument();
  });

  it('returns null when rows are empty or chart type is table', () => {
    const { container: emptyContainer } = render(
      <AskAIChart
        chart={{ type: 'bar', title: 'Empty', xKey: 'a', yKeys: [{ key: 'b', label: 'B', format: 'int' }] }}
        rows={[]}
      />,
    );
    expect(emptyContainer.firstChild).toBeNull();

    const { container: tableContainer } = render(
      <AskAIChart
        chart={{ type: 'table', title: 'Table', xKey: '', yKeys: [] }}
        rows={[{ a: 1 }]}
      />,
    );
    expect(tableContainer.firstChild).toBeNull();
  });
});

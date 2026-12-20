// worker/src/admin/leads.test.ts
import { describe, expect, it, vi } from 'vitest';

function mockEnv() {
  return {
    SUPABASE_URL: 'x', SUPABASE_SERVICE_KEY: 'x',
    UPI_ID: 'x', APPS_SCRIPT_URL: '', APPS_SCRIPT_SECRET: '', BGC_SITE_URL: '',
    CF_ACCESS_TEAM_DOMAIN: 'x', CF_ACCESS_AUD: 'x', ADMIN_EMAILS: '', ENVIRONMENT: 'production',
  } as any;
}

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));

import { getSupabase } from '../supabase';
import { handleListLeads, handleUpdateLead, handleExportLeads } from './leads';

interface QueryCapture {
  filters: Array<{ op: string; col: string; val: any }>;
}

function buildListMock(rows: any[], capture: QueryCapture) {
  const builder: any = {
    select: () => builder,
    is: (col: string, val: any) => { capture.filters.push({ op: 'is', col, val }); return builder; },
    eq: (col: string, val: any) => { capture.filters.push({ op: 'eq', col, val }); return builder; },
    not: (col: string, op: string, val: any) => { capture.filters.push({ op: `not.${op}`, col, val }); return builder; },
    gte: (col: string, val: any) => { capture.filters.push({ op: 'gte', col, val }); return builder; },
    order: () => builder,
    limit: async () => ({ data: rows, error: null }),
  };
  return { from: (t: string) => { if (t !== 'leads') throw new Error('bad table ' + t); return builder; } };
}

describe('handleListLeads', () => {
  it('default filters: open + non-junk + last 30 days', async () => {
    const capture: QueryCapture = { filters: [] };
    (getSupabase as any).mockReturnValue(buildListMock([], capture));
    const req = new Request('http://localhost/api/admin/leads');
    const res = await handleListLeads(req, mockEnv());
    expect(res.status).toBe(200);
    expect(capture.filters).toContainEqual({ op: 'is', col: 'converted_at', val: null });
    expect(capture.filters).toContainEqual({ op: 'is', col: 'junk_at', val: null });
    expect(capture.filters.some((f) => f.op === 'gte' && f.col === 'created_at')).toBe(true);
  });

  it('include_converted=1 drops the converted_at filter', async () => {
    const capture: QueryCapture = { filters: [] };
    (getSupabase as any).mockReturnValue(buildListMock([], capture));
    const req = new Request('http://localhost/api/admin/leads?include_converted=1');
    await handleListLeads(req, mockEnv());
    expect(capture.filters.find((f) => f.col === 'converted_at')).toBeUndefined();
  });

  it('event_id filter is applied', async () => {
    const capture: QueryCapture = { filters: [] };
    (getSupabase as any).mockReturnValue(buildListMock([], capture));
    const req = new Request('http://localhost/api/admin/leads?event_id=E1');
    await handleListLeads(req, mockEnv());
    expect(capture.filters).toContainEqual({ op: 'eq', col: 'event_id', val: 'E1' });
  });

  it('has_name=yes uses not.is.null', async () => {
    const capture: QueryCapture = { filters: [] };
    (getSupabase as any).mockReturnValue(buildListMock([], capture));
    const req = new Request('http://localhost/api/admin/leads?has_name=yes');
    await handleListLeads(req, mockEnv());
    expect(capture.filters).toContainEqual({ op: 'not.is', col: 'name', val: null });
  });

  it('waitlist=only filters to rows with waitlist_at set and skips default 30-day window', async () => {
    const capture: QueryCapture = { filters: [] };
    (getSupabase as any).mockReturnValue(buildListMock([], capture));
    const req = new Request('http://localhost/api/admin/leads?waitlist=only');
    await handleListLeads(req, mockEnv());
    expect(capture.filters).toContainEqual({ op: 'not.is', col: 'waitlist_at', val: null });
    expect(capture.filters.some((f) => f.op === 'gte' && f.col === 'created_at')).toBe(false);
  });

  it('waitlist=only respects an explicit since parameter', async () => {
    const capture: QueryCapture = { filters: [] };
    (getSupabase as any).mockReturnValue(buildListMock([], capture));
    const req = new Request('http://localhost/api/admin/leads?waitlist=only&since=2026-05-01T00:00:00Z');
    await handleListLeads(req, mockEnv());
    expect(capture.filters).toContainEqual({ op: 'gte', col: 'created_at', val: '2026-05-01T00:00:00.000Z' });
  });

  it('waitlist=exclude filters to rows with no waitlist_at', async () => {
    const capture: QueryCapture = { filters: [] };
    (getSupabase as any).mockReturnValue(buildListMock([], capture));
    const req = new Request('http://localhost/api/admin/leads?waitlist=exclude');
    await handleListLeads(req, mockEnv());
    expect(capture.filters).toContainEqual({ op: 'is', col: 'waitlist_at', val: null });
  });

  it('hides waitlisted players for past events while keeping upcoming waitlists', async () => {
    const capture: QueryCapture = { filters: [] };
    const pastIso = new Date(Date.now() - 86400_000).toISOString();
    const futureIso = new Date(Date.now() + 86400_000).toISOString();
    (getSupabase as any).mockReturnValue(buildListMock([
      {
        id: 'WL_PAST', phone: '9000000001', name: 'Old Waitlist', event_id: 'E_OLD',
        last_step: 'name_entered', waitlist_at: pastIso, converted_at: null, junk_at: null,
        created_at: pastIso, events: { name: 'Past Event', date: pastIso, ends_at: pastIso },
      },
      {
        id: 'WL_FUTURE', phone: '9000000002', name: 'Upcoming Waitlist', event_id: 'E_NEW',
        last_step: 'name_entered', waitlist_at: pastIso, converted_at: null, junk_at: null,
        created_at: pastIso, events: { name: 'Future Event', date: futureIso, ends_at: futureIso },
      },
    ], capture));

    const res = await handleListLeads(new Request('http://localhost/api/admin/leads'), mockEnv());
    expect(res.status).toBe(200);
    const body = await res.json() as { leads: Array<{ id: string }> };
    expect(body.leads.map((l) => l.id)).toEqual(['WL_FUTURE']);
  });

  it('hides open drop-offs while an active pending checkout hold exists for the same phone+event', async () => {
    const futureIso = new Date(Date.now() + 86400_000).toISOString();
    const leadsRows = [
      {
        id: 'L_PAYING', phone: '9000000001', name: 'Still Paying', event_id: 'E1',
        last_step: 'checkout_started', waitlist_at: null, converted_at: null, junk_at: null,
        created_at: futureIso, events: { name: 'Tabletop Tour', date: futureIso, ends_at: futureIso },
      },
      {
        id: 'L_EXPIRED', phone: '9000000002', name: 'Abandoned', event_id: 'E1',
        last_step: 'checkout_started', waitlist_at: null, converted_at: null, junk_at: null,
        created_at: futureIso, events: { name: 'Tabletop Tour', date: futureIso, ends_at: futureIso },
      },
    ];
    const leadsBuilder: any = {
      select: () => leadsBuilder, is: () => leadsBuilder, eq: () => leadsBuilder,
      not: () => leadsBuilder, gte: () => leadsBuilder, order: () => leadsBuilder,
      limit: async () => ({ data: leadsRows, error: null }),
    };
    const regsBuilder: any = {
      select: () => regsBuilder, in: () => regsBuilder,
      neq: async () => ({ data: [{ phone: '9000000001', event_id: 'E1' }], error: null }),
    };
    (getSupabase as any).mockReturnValue({
      from: (t: string) => (t === 'registrations' ? regsBuilder : leadsBuilder),
    });

    const res = await handleListLeads(new Request('http://localhost/api/admin/leads'), mockEnv());
    expect(res.status).toBe(200);
    const body = await res.json() as { leads: Array<{ id: string }> };
    expect(body.leads.map((l) => l.id)).toEqual(['L_EXPIRED']);
  });

  it('attaches matched_user for full admins and omits it for event-scoped partner views', async () => {
    const futureIso = new Date(Date.now() + 86400_000).toISOString();
    const leadsRows = [
      {
        id: 'WL1', phone: '9845012345', name: 'Asha', event_id: 'E1',
        last_step: 'details_entered', waitlist_at: futureIso, converted_at: null, junk_at: null,
        created_at: futureIso, events: { name: 'Board Game Night', date: futureIso, ends_at: futureIso },
      },
    ];
    const leadsBuilder: any = {
      select: () => leadsBuilder, is: () => leadsBuilder, eq: () => leadsBuilder, in: () => leadsBuilder,
      not: () => leadsBuilder, gte: () => leadsBuilder, order: () => leadsBuilder,
      limit: async () => ({ data: leadsRows, error: null }),
    };
    const usersBuilder: any = {
      select: () => usersBuilder,
      in: async () => ({
        data: [{ id: 'U1', phone: '9845012345', name: 'Asha Rao', email: 'asha@example.com', is_community_host: true }],
        error: null,
      }),
    };
    (getSupabase as any).mockReturnValue({
      from: (t: string) => (t === 'users' ? usersBuilder : leadsBuilder),
    });

    const adminRes = await handleListLeads(new Request('http://localhost/api/admin/leads?waitlist=only'), mockEnv());
    const adminBody = await adminRes.json() as { leads: Array<{ matched_user?: any }> };
    expect(adminBody.leads[0].matched_user).toEqual({
      id: 'U1',
      name: 'Asha Rao',
      email: 'asha@example.com',
      is_community_host: true,
    });

    const partnerRes = await handleListLeads(new Request('http://localhost/api/admin/leads?waitlist=only'), mockEnv(), ['E1']);
    const partnerBody = await partnerRes.json() as { leads: Array<{ matched_user?: any }> };
    expect(partnerBody.leads[0].matched_user).toBeUndefined();
  });
});

describe('handleUpdateLead', () => {
  it('PATCH { junk: true } sets junk_at', async () => {
    const captured: { update: any; eq: { col: string; val: any } | null } = { update: null, eq: null };
    (getSupabase as any).mockReturnValue({
      from: () => ({
        update: (arg: any) => { captured.update = arg; return {
          eq: async (col: string, val: any) => { captured.eq = { col, val }; return { error: null }; },
        }; },
      }),
    });
    const req = new Request('http://localhost/api/admin/leads/L1', {
      method: 'PATCH',
      body: JSON.stringify({ junk: true }),
    });
    const res = await handleUpdateLead('L1', req, mockEnv());
    expect(res.status).toBe(200);
    expect(captured.update.junk_at).toBeTruthy();
    expect(captured.eq).toEqual({ col: 'id', val: 'L1' });
  });

  it('PATCH with no recognised fields returns 400', async () => {
    (getSupabase as any).mockReturnValue({ from: () => ({}) });
    const req = new Request('http://localhost/api/admin/leads/L1', {
      method: 'PATCH',
      body: JSON.stringify({ foo: 'bar' }),
    });
    const res = await handleUpdateLead('L1', req, mockEnv());
    expect(res.status).toBe(400);
  });
});

describe('handleExportLeads', () => {
  it('returns CSV with header + one data row', async () => {
    const capture: QueryCapture = { filters: [] };
    (getSupabase as any).mockReturnValue(buildListMock([
      {
        id: 'L1', phone: '9876543210', name: 'Asha', event_id: 'E1',
        last_step: 'name_entered', source: { utm_source: 'ig' },
        converted_at: null, junk_at: null, created_at: '2026-05-15T00:00:00Z',
        events: { name: 'Game Night' },
      },
    ], capture));
    const req = new Request('http://localhost/api/admin/leads/export');
    const res = await handleExportLeads(req, mockEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/csv');
    const body = await res.text();
    const lines = body.trim().split('\n');
    expect(lines[0]).toContain('phone');
    expect(lines.length).toBe(2);
    expect(lines[1]).toContain('9876543210');
  });

  it('escapes formula-injection in name cells', async () => {
    const capture: QueryCapture = { filters: [] };
    (getSupabase as any).mockReturnValue(buildListMock([
      {
        id: 'L1', phone: '9876543210', name: '=cmd|attack', event_id: 'E1',
        last_step: 'name_entered', source: null,
        converted_at: null, junk_at: null, created_at: '2026-05-15T00:00:00Z',
        events: { name: 'Game Night' },
      },
    ], capture));
    const req = new Request('http://localhost/api/admin/leads/export');
    const res = await handleExportLeads(req, mockEnv());
    const body = await res.text();
    expect(body).toContain("'=cmd|attack");
  });

  it('uses waitlist.csv and drop-offs.csv filenames based on waitlist filter', async () => {
    const capture: QueryCapture = { filters: [] };
    (getSupabase as any).mockReturnValue(buildListMock([], capture));

    const wlRes = await handleExportLeads(new Request('http://localhost/api/admin/leads/export?waitlist=only'), mockEnv());
    expect(wlRes.headers.get('Content-Disposition')).toContain('filename="waitlist.csv"');

    const doRes = await handleExportLeads(new Request('http://localhost/api/admin/leads/export?waitlist=exclude'), mockEnv());
    expect(doRes.headers.get('Content-Disposition')).toContain('filename="drop-offs.csv"');
  });
});

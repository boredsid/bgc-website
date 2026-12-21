// worker/src/admin/corporate-enquiries.test.ts
import { describe, expect, it, vi } from 'vitest';

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));

import { getSupabase } from '../supabase';
import { handleListCorporateEnquiries, handleUpdateCorporateEnquiry } from './corporate-enquiries';

const env = {} as any;

function patch(body: unknown) {
  return new Request('http://localhost/api/admin/corporate-enquiries/enq-1', {
    method: 'PATCH',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function updateMock(capture: { update: any; id: any }, result: { data: any; error: any }) {
  return {
    from: () => ({
      update: (arg: any) => {
        capture.update = arg;
        return {
          eq: (_col: string, id: string) => {
            capture.id = id;
            return { select: () => ({ maybeSingle: async () => result }) };
          },
        };
      },
    }),
  };
}

describe('handleUpdateCorporateEnquiry', () => {
  it('updates the stage and trims notes', async () => {
    const capture = { update: null as any, id: null as any };
    (getSupabase as any).mockReturnValue(updateMock(capture, { data: { id: 'enq-1', status: 'contacted' }, error: null }));
    const res = await handleUpdateCorporateEnquiry('enq-1', patch({ status: 'contacted', admin_notes: '  Called, sending deck ' }), env);
    expect(res.status).toBe(200);
    expect(capture.id).toBe('enq-1');
    expect(capture.update.status).toBe('contacted');
    expect(capture.update.admin_notes).toBe('Called, sending deck');
    expect(typeof capture.update.updated_at).toBe('string');
  });

  it('clears notes when given an empty string', async () => {
    const capture = { update: null as any, id: null as any };
    (getSupabase as any).mockReturnValue(updateMock(capture, { data: { id: 'enq-1' }, error: null }));
    await handleUpdateCorporateEnquiry('enq-1', patch({ admin_notes: '   ' }), env);
    expect(capture.update.admin_notes).toBeNull();
    expect(capture.update).not.toHaveProperty('status');
  });

  it.each([
    ['an unknown stage', { status: 'maybe' }],
    ['notes that are not text', { admin_notes: 42 }],
    ['notes that are too long', { admin_notes: 'x'.repeat(4001) }],
    ['an empty update', {}],
    ['invalid JSON', 'nope'],
  ])('rejects %s with 400', async (_label, body) => {
    const capture = { update: null as any, id: null as any };
    (getSupabase as any).mockReturnValue(updateMock(capture, { data: null, error: null }));
    const res = await handleUpdateCorporateEnquiry('enq-1', patch(body), env);
    expect(res.status).toBe(400);
    expect(capture.update).toBeNull();
  });

  it('returns 404 when the enquiry is gone', async () => {
    (getSupabase as any).mockReturnValue(updateMock({ update: null, id: null }, { data: null, error: null }));
    const res = await handleUpdateCorporateEnquiry('enq-1', patch({ status: 'won' }), env);
    expect(res.status).toBe(404);
  });
});

describe('handleListCorporateEnquiries', () => {
  function listMock(capture: { neq: any }, rows: any[]) {
    const chain: any = {
      neq: (col: string, val: string) => { capture.neq = [col, val]; return chain; },
      order: () => chain,
      limit: async () => ({ data: rows, error: null }),
    };
    return { from: () => ({ select: () => chain }) };
  }

  it('hides junk by default and counts new enquiries', async () => {
    const capture = { neq: null as any };
    (getSupabase as any).mockReturnValue(listMock(capture, [{ status: 'new' }, { status: 'contacted' }, { status: 'new' }]));
    const res = await handleListCorporateEnquiries(new URL('http://x/api/admin/corporate-enquiries'), env);
    const json = await res.json();
    expect(capture.neq).toEqual(['status', 'junk']);
    expect(json.new_count).toBe(2);
    expect(json.enquiries).toHaveLength(3);
  });

  it('includes junk when asked', async () => {
    const capture = { neq: null as any };
    (getSupabase as any).mockReturnValue(listMock(capture, []));
    await handleListCorporateEnquiries(new URL('http://x/api/admin/corporate-enquiries?include_junk=1'), env);
    expect(capture.neq).toBeNull();
  });
});

// worker/src/admin/corporate-events.test.ts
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
import {
  handleListCorporateEvents,
  handleCreateCorporateEvent,
  handleUpdateCorporateEvent,
  handleDeleteCorporateEvent,
  handleUploadCorporateLogo,
  parseCompanies,
} from './corporate-events';

function postJson(body: unknown): Request {
  return new Request('http://localhost/api/admin/corporate-events', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

function buildInsertMock(capture: { row?: any }, result: any = { id: 'CE1' }) {
  return {
    from: () => ({
      insert: (row: any) => {
        capture.row = row;
        return { select: () => ({ single: async () => ({ data: result, error: null }) }) };
      },
    }),
  };
}

describe('handleCreateCorporateEvent', () => {
  it('rejects a missing company name', async () => {
    const res = await handleCreateCorporateEvent(postJson({ event_date: '2026-08-01' }), mockEnv());
    expect(res.status).toBe(400);
  });

  it('rejects a malformed event date', async () => {
    const res = await handleCreateCorporateEvent(
      postJson({ company_name: 'Acme', event_date: '01/08/2026' }),
      mockEnv(),
    );
    expect(res.status).toBe(400);
  });

  it('rejects a non-integer headcount', async () => {
    const res = await handleCreateCorporateEvent(
      postJson({ company_name: 'Acme', event_date: '2026-08-01', headcount: 2.5 }),
      mockEnv(),
    );
    expect(res.status).toBe(400);
  });

  it('trims strings and nulls empty optionals on insert', async () => {
    const capture: { row?: any } = {};
    (getSupabase as any).mockReturnValue(buildInsertMock(capture));
    const res = await handleCreateCorporateEvent(
      postJson({ company_name: '  Acme Corp ', title: '  ', event_date: '2026-08-01', description: ' Offsite ' }),
      mockEnv(),
    );
    expect(res.status).toBe(200);
    expect(capture.row).toEqual({
      companies: [{ name: 'Acme Corp', logo_url: null }],
      title: null,
      event_date: '2026-08-01',
      description: 'Offsite',
    });
  });

  it('stores several companies in order, trimmed, with optional logos', async () => {
    const capture: { row?: any } = {};
    (getSupabase as any).mockReturnValue(buildInsertMock(capture));
    const res = await handleCreateCorporateEvent(
      postJson({
        companies: [
          { name: ' Basecamp ', logo_url: 'https://boardgamecompany.in/corporate-logos/basecamp.svg' },
          { name: 'Wispr Flow', logo_url: '' },
        ],
        event_date: '2026-08-08',
      }),
      mockEnv(),
    );
    expect(res.status).toBe(200);
    expect(capture.row.companies).toEqual([
      { name: 'Basecamp', logo_url: 'https://boardgamecompany.in/corporate-logos/basecamp.svg' },
      { name: 'Wispr Flow', logo_url: null },
    ]);
    expect(capture.row).not.toHaveProperty('company_name');
  });

  it('keeps accepting the legacy single-company fields', async () => {
    const capture: { row?: any } = {};
    (getSupabase as any).mockReturnValue(buildInsertMock(capture));
    await handleCreateCorporateEvent(
      postJson({ company_name: 'Acme', logo_url: 'https://x.test/a.png', event_date: '2026-08-01' }),
      mockEnv(),
    );
    expect(capture.row.companies).toEqual([{ name: 'Acme', logo_url: 'https://x.test/a.png' }]);
  });
});

describe('parseCompanies', () => {
  it.each([
    [[], 'Add at least one company'],
    ['Acme', 'Add at least one company'],
    [[{ name: '  ' }], 'Company 1 needs a name'],
    [[{ name: 'Acme' }, { name: 'acme' }], 'acme is listed twice — remove one of them'],
    [[{ name: 'A × B' }], 'Put each company in its own row instead of joining them with "×"'],
    [[{ name: 'Acme', logo_url: 'javascript:alert(1)' }], 'The logo for Acme must be an uploaded image link'],
    [Array.from({ length: 9 }, (_, i) => ({ name: `Co ${i}` })), 'An event can list at most 8 companies'],
  ])('rejects %j', (input, message) => {
    expect(parseCompanies(input)).toBe(message);
  });

  it('rejects an empty company list on update', async () => {
    const res = await handleUpdateCorporateEvent('CE1', postJson({ companies: [] }), mockEnv());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Add at least one company' });
  });
});

describe('handleUpdateCorporateEvent', () => {
  function buildUpdateMock(capture: { row?: any }, result: any, existingCompanies: any[] = []) {
    return {
      from: () => ({
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: { companies: existingCompanies }, error: null }) }),
        }),
        update: (row: any) => {
          capture.row = row;
          return {
            eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: result, error: null }) }) }),
          };
        },
      }),
    };
  }

  it('404s when the row does not exist', async () => {
    (getSupabase as any).mockReturnValue(buildUpdateMock({}, null));
    const res = await handleUpdateCorporateEvent('missing', postJson({ company_name: 'Acme' }), mockEnv());
    expect(res.status).toBe(404);
  });

  it('rejects an empty update', async () => {
    const res = await handleUpdateCorporateEvent('CE1', postJson({}), mockEnv());
    expect(res.status).toBe(400);
  });

  it('keeps a multi-company list when a stale admin build echoes the joined name back', async () => {
    const capture: { row?: any } = {};
    const existing = [
      { name: 'Basecamp', logo_url: 'https://x.test/b.svg' },
      { name: 'Wispr Flow', logo_url: 'https://x.test/w.svg' },
    ];
    (getSupabase as any).mockReturnValue(buildUpdateMock(capture, { id: 'CE1' }, existing));
    const res = await handleUpdateCorporateEvent(
      'CE1',
      postJson({ company_name: 'Basecamp × Wispr Flow', logo_url: 'https://x.test/b.svg', title: 'Night', event_date: '2026-08-08' }),
      mockEnv(),
    );
    expect(res.status).toBe(200);
    expect(capture.row).not.toHaveProperty('companies');
    expect(capture.row.title).toBe('Night');
  });

  it('still treats a genuinely new legacy company name as a rename', async () => {
    const capture: { row?: any } = {};
    const existing = [{ name: 'A', logo_url: null }, { name: 'B', logo_url: null }];
    (getSupabase as any).mockReturnValue(buildUpdateMock(capture, { id: 'CE1' }, existing));
    await handleUpdateCorporateEvent('CE1', postJson({ company_name: 'Acme' }), mockEnv());
    expect(capture.row.companies).toEqual([{ name: 'Acme', logo_url: null }]);
  });

  it('applies partial updates and stamps updated_at', async () => {
    const capture: { row?: any } = {};
    (getSupabase as any).mockReturnValue(buildUpdateMock(capture, { id: 'CE1' }));
    const res = await handleUpdateCorporateEvent('CE1', postJson({ is_published: false }), mockEnv());
    expect(res.status).toBe(200);
    expect(capture.row.is_published).toBe(false);
    expect(typeof capture.row.updated_at).toBe('string');
  });
});

describe('handleListCorporateEvents / handleDeleteCorporateEvent', () => {
  it('lists rows newest event first', async () => {
    const order = vi.fn(async () => ({ data: [{ id: 'CE1' }], error: null }));
    (getSupabase as any).mockReturnValue({ from: () => ({ select: () => ({ order }) }) });
    const res = await handleListCorporateEvents(mockEnv());
    expect(res.status).toBe(200);
    expect(order).toHaveBeenCalledWith('event_date', { ascending: false });
    expect(await res.json()).toEqual({ corporate_events: [{ id: 'CE1' }] });
  });

  it('deletes by id', async () => {
    const eq = vi.fn(async () => ({ error: null }));
    (getSupabase as any).mockReturnValue({ from: () => ({ delete: () => ({ eq }) }) });
    const res = await handleDeleteCorporateEvent('CE1', mockEnv());
    expect(res.status).toBe(200);
    expect(eq).toHaveBeenCalledWith('id', 'CE1');
  });
});

describe('handleUploadCorporateLogo', () => {
  const PNG_B64 = btoa('fake-png-bytes');

  function buildStorageMock(capture: { path?: string; contentType?: string }) {
    return {
      storage: {
        from: () => ({
          upload: async (path: string, _bytes: Uint8Array, opts: { contentType: string }) => {
            capture.path = path;
            capture.contentType = opts.contentType;
            return { error: null };
          },
          getPublicUrl: (path: string) => ({ data: { publicUrl: `https://x.supabase.co/storage/v1/object/public/corporate-logos/${path}` } }),
        }),
      },
    };
  }

  it('rejects non-image content types', async () => {
    const res = await handleUploadCorporateLogo(
      postJson({ content_type: 'application/pdf', data_base64: PNG_B64 }),
      mockEnv(),
    );
    expect(res.status).toBe(400);
  });

  it('rejects invalid base64', async () => {
    const res = await handleUploadCorporateLogo(
      postJson({ content_type: 'image/png', data_base64: '!!not-base64!!' }),
      mockEnv(),
    );
    expect(res.status).toBe(400);
  });

  it('rejects images over 2 MB', async () => {
    const big = btoa('x'.repeat(2 * 1024 * 1024 + 1));
    const res = await handleUploadCorporateLogo(
      postJson({ content_type: 'image/png', data_base64: big }),
      mockEnv(),
    );
    expect(res.status).toBe(400);
  });

  it('uploads and returns the public URL', async () => {
    const capture: { path?: string; contentType?: string } = {};
    (getSupabase as any).mockReturnValue(buildStorageMock(capture));
    const res = await handleUploadCorporateLogo(
      postJson({ content_type: 'image/png', data_base64: PNG_B64 }),
      mockEnv(),
    );
    expect(res.status).toBe(200);
    expect(capture.contentType).toBe('image/png');
    expect(capture.path).toMatch(/\.png$/);
    const body = (await res.json()) as { url: string };
    expect(body.url).toContain(`corporate-logos/${capture.path}`);
  });
});

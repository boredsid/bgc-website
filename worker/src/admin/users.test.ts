import { describe, expect, it, vi } from 'vitest';

vi.mock('../supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('../credits', () => ({
  getUserBalance: vi.fn(async () => 0),
  recordCreditEvent: vi.fn(async () => {}),
}));

import { getSupabase } from '../supabase';
import { handleCreateUser, handleUpdateUser } from './users';

const env = { SUPABASE_URL: 'x', SUPABASE_SERVICE_KEY: 'x' } as any;

describe('handleCreateUser', () => {
  it('rejects duplicate phone with 409 and existing_user_id', async () => {
    (getSupabase as any).mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: { id: 'u1', name: 'Priya', phone: '9845122044' }, error: null }),
          }),
        }),
      }),
    });
    const req = new Request('http://localhost/api/admin/users', {
      method: 'POST',
      body: JSON.stringify({ name: 'Priya Desai', phone: '98451 22044' }),
    });
    const res = await handleCreateUser(req, env);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ existing_user_id: 'u1' });
  });

  it('creates a new person with normalized phone and trimmed notes', async () => {
    let inserted: Record<string, unknown> | null = null;
    (getSupabase as any).mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
        insert: (row: Record<string, unknown>) => {
          inserted = row;
          return {
            select: () => ({
              single: async () => ({ data: { id: 'u2', ...row }, error: null }),
            }),
          };
        },
      }),
    });
    const req = new Request('http://localhost/api/admin/users', {
      method: 'POST',
      body: JSON.stringify({ name: 'Rohan Shetty', phone: '+91 98450 31207', notes: '  Prefers heavy euros  ' }),
    });
    const res = await handleCreateUser(req, env);
    expect(res.status).toBe(201);
    expect(inserted).toMatchObject({
      name: 'Rohan Shetty',
      phone: '9845031207',
      notes: 'Prefers heavy euros',
      source: 'admin',
    });
  });
});

describe('handleUpdateUser notes', () => {
  it('updates and clears notes cleanly', async () => {
    let updated: Record<string, unknown> | null = null;
    (getSupabase as any).mockReturnValue({
      from: () => ({
        update: (row: Record<string, unknown>) => {
          updated = row;
          return {
            eq: () => ({
              select: () => ({
                maybeSingle: async () => ({ data: { id: 'u1', ...row }, error: null }),
              }),
            }),
          };
        },
      }),
    });
    const req = new Request('http://localhost/api/admin/users/u1', {
      method: 'PATCH',
      body: JSON.stringify({ notes: '   ' }),
    });
    const res = await handleUpdateUser('u1', req, env);
    expect(res.status).toBe(200);
    expect(updated).toEqual({ notes: null });
  });
});

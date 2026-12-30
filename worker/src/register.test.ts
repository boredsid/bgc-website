import { describe, expect, it, vi } from 'vitest';

function mockEnv() {
  return {
    SUPABASE_URL: 'x', SUPABASE_SERVICE_KEY: 'x',
    UPI_ID: 'x', APPS_SCRIPT_URL: '', APPS_SCRIPT_SECRET: '', BGC_SITE_URL: '',
    CF_ACCESS_TEAM_DOMAIN: 'x', CF_ACCESS_AUD: 'x', ADMIN_EMAILS: '', ENVIRONMENT: 'production',
  } as any;
}

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));
vi.mock('./event-clash', () => ({
  findEventClash: vi.fn(async () => null),
  clashMessage: vi.fn(() => ''),
}));

vi.mock('./email', () => ({
  sendEventRegistrationEmail: vi.fn(async () => undefined),
  sendEventRegistrationEmailTracked: vi.fn(async () => ({ ok: true })),
}));
vi.mock('./credits', () => ({
  applyCreditsToTotal: vi.fn(async (_s: any, _u: string, total: number) => ({ creditsApplied: 0, finalAmount: total })),
  recordCreditEvent: vi.fn(async () => undefined),
}));
vi.mock('./promos', () => ({
  getApplicablePromo: vi.fn(async () => null),
  consumePromoUses: vi.fn(async () => true),
  restorePromoUses: vi.fn(async () => undefined),
}));

import { getSupabase } from './supabase';
import { findEventClash } from './event-clash';
import { sendEventRegistrationEmailTracked } from './email';
import { handleRegister } from './register';

function buildSupabaseMock(capture: { leadUpdate: any }) {
  return {
    from: (table: string) => {
      if (table === 'events') {
        return {
          select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: {
            id: 'E1', name: 'Test', date: '2026-06-01', venue_name: 'V', venue_area: null,
            price: 500, capacity: 10, custom_questions: [], price_includes: null, is_published: true,
            guild_path_exclusive: false,
          }, error: null }) }) }) }),
        };
      }
      if (table === 'registrations') {
        return {
          select: () => ({ eq: () => ({ neq: async () => ({ data: [], error: null }) }) }),
          insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'R1' }, error: null }) }) }),
        };
      }
      if (table === 'users') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
          insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'U1' }, error: null }) }) }),
        };
      }
      if (table === 'guild_path_members') {
        return {
          select: () => ({ eq: () => ({ eq: () => ({ gte: () => ({ order: async () => ({ data: [], error: null }) }) }) }) }),
        };
      }
      if (table === 'leads') {
        return {
          update: (arg: any) => {
            capture.leadUpdate = { ...capture.leadUpdate, set: arg };
            return {
              eq: (c1: string, v1: string) => {
                capture.leadUpdate = { ...capture.leadUpdate, [c1]: v1 };
                return {
                  eq: (c2: string, v2: string) => {
                    capture.leadUpdate = { ...capture.leadUpdate, [c2]: v2 };
                    return {
                      is: (c3: string, v3: any) => {
                        capture.leadUpdate = { ...capture.leadUpdate, [`${c3}_is`]: v3 };
                        return {
                          is: async (c4: string, v4: any) => {
                            capture.leadUpdate = { ...capture.leadUpdate, [`${c4}_is`]: v4 };
                            return { error: null };
                          },
                        };
                      },
                    };
                  },
                };
              },
            };
          },
        };
      }
      return null;
    },
  };
}

describe('handleRegister same-time clash', () => {
  it('refuses when the number is already booked for a concurrent event', async () => {
    let registrationsRead = false;
    (getSupabase as any).mockReturnValue({
      from: (table: string) => {
        if (table === 'events') {
          return {
            select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: {
              id: 'E1', name: 'Catan Cup', date: '2026-06-01T13:30:00+00:00',
              is_published: true, capacity: 10, price: 500, custom_questions: [],
            }, error: null }) }) }) }),
          };
        }
        if (table === 'registrations') registrationsRead = true;
        return null;
      },
    });
    (findEventClash as any).mockResolvedValueOnce({
      event: {
        id: 'E2', name: 'Werewolf Night', date: '2026-06-01T13:30:00+00:00',
        end_date: null, is_all_day: false, venue_name: 'Indiranagar',
      },
      seats: 1,
    });

    const req = new Request('http://localhost/api/register', {
      method: 'POST',
      body: JSON.stringify({
        event_id: 'E1',
        name: 'Asha',
        phone: '9876543210',
        email: 'a@b.com',
        seats: 1,
        custom_answers: {},
        payment_status: 'pending',
      }),
    });
    const res = await handleRegister(req, mockEnv(), { waitUntil: () => {} } as any);

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: 'time_clash',
      clashing_event: { id: 'E2', name: 'Werewolf Night' },
    });
    // Refused before anything is read, let alone written.
    expect(registrationsRead).toBe(false);
  });
});

describe('handleRegister lead conversion', () => {
  it('rejects BGC registration for an externally managed event', async () => {
    let registrationsRead = false;
    (getSupabase as any).mockReturnValue({
      from: (table: string) => {
        if (table === 'events') {
          return {
            select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: {
              id: 'E1',
              name: 'TTRPGcon',
              is_published: true,
              externally_managed: true,
              external_registration_url: 'https://ttrpgcon.example/register',
            }, error: null }) }) }) }),
          };
        }
        if (table === 'registrations') registrationsRead = true;
        return null;
      },
    });

    const req = new Request('http://localhost/api/register', {
      method: 'POST',
      body: JSON.stringify({
        event_id: 'E1',
        name: 'Asha',
        phone: '9876543210',
        email: 'a@b.com',
        seats: 1,
        custom_answers: {},
        payment_status: 'pending',
      }),
    });
    const res = await handleRegister(req, mockEnv(), { waitUntil: () => {} } as any);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: 'external_registration',
      external_registration_url: 'https://ttrpgcon.example/register',
    });
    expect(registrationsRead).toBe(false);
  });

  it('marks matching open lead as converted after successful registration', async () => {
    const capture = { leadUpdate: null as any };
    (getSupabase as any).mockReturnValue(buildSupabaseMock(capture));

    const req = new Request('http://localhost/api/register', {
      method: 'POST',
      body: JSON.stringify({
        event_id: 'E1',
        name: 'Asha',
        phone: '9876543210',
        email: 'a@b.com',
        seats: 1,
        custom_answers: {},
        payment_status: 'pending',
      }),
    });
    const ctx = { waitUntil: (p: Promise<unknown>) => p } as any;

    const res = await handleRegister(req, mockEnv(), ctx);
    expect(res.status).toBe(200);

    expect(capture.leadUpdate).not.toBeNull();
    expect(capture.leadUpdate.set.converted_at).toBeTruthy();
    expect(capture.leadUpdate.set.registration_id).toBe('R1');
    expect(capture.leadUpdate.phone).toBe('9876543210');
    expect(capture.leadUpdate.event_id).toBe('E1');
    expect(capture.leadUpdate.converted_at_is).toBeNull();
    expect(capture.leadUpdate.junk_at_is).toBeNull();
  });

  it('registration still succeeds when lead conversion throws', async () => {
    // Build a mock where the leads.update chain throws — simulates a transient DB
    // error. The conversion side-effect is wrapped in try/catch and must not fail
    // the registration. This also covers the re-registration case: re-running on
    // an already-converted row is a no-op at the SQL level (WHERE converted_at
    // IS NULL matches nothing) and never throws — but if it ever did, the user
    // would still get their registration.
    (getSupabase as any).mockReturnValue({
      from: (table: string) => {
        if (table === 'events') return {
          select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: {
            id: 'E1', name: 'Test', date: '2026-06-01', venue_name: 'V', venue_area: null,
            price: 500, capacity: 10, custom_questions: [], price_includes: null, is_published: true,
            guild_path_exclusive: false,
          }, error: null }) }) }) }),
        };
        if (table === 'registrations') return {
          select: () => ({ eq: () => ({ neq: async () => ({ data: [], error: null }) }) }),
          insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'R1' }, error: null }) }) }),
        };
        if (table === 'users') return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
          insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'U1' }, error: null }) }) }),
        };
        if (table === 'guild_path_members') return {
          select: () => ({ eq: () => ({ eq: () => ({ gte: () => ({ order: async () => ({ data: [], error: null }) }) }) }) }),
        };
        if (table === 'leads') return {
          update: () => { throw new Error('simulated DB failure'); },
        };
        return null;
      },
    });

    const req = new Request('http://localhost/api/register', {
      method: 'POST',
      body: JSON.stringify({
        event_id: 'E1', name: 'Asha', phone: '9876543210', email: 'a@b.com',
        seats: 1, custom_answers: {}, payment_status: 'pending',
      }),
    });
    const ctx = { waitUntil: (p: Promise<unknown>) => p } as any;
    const res = await handleRegister(req, mockEnv(), ctx);
    expect(res.status).toBe(200);
  });
});

describe('handleRegister guild-path exclusive gate', () => {
  function buildSupabaseMock(opts: {
    eventExclusive: boolean;
    isMember: boolean;
  }) {
    const member = opts.isMember
      ? { id: 'M1', tier: 'adventurer', expires_at: '2099-01-01', plus_ones_used: 0 }
      : null;
    return {
      from: (table: string) => {
        if (table === 'events') {
          return {
            select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: {
              id: 'E1', name: 'Test', date: '2026-06-01', venue_name: 'V', venue_area: null,
              price: 500, capacity: 10, custom_questions: [], price_includes: null,
              is_published: true, guild_path_exclusive: opts.eventExclusive,
            }, error: null }) }) }) }),
          };
        }
        if (table === 'registrations') {
          const emptyArr = async () => ({ data: [], error: null });
          return {
            select: () => ({ eq: () => ({ eq: () => ({ neq: emptyArr }), neq: emptyArr }) }),
            insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'R1' }, error: null }) }) }),
          };
        }
        if (table === 'users') {
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: opts.isMember ? { id: 'U1' } : null, error: null }) }) }),
            insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'U1' }, error: null }) }) }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === 'guild_path_members') {
          return {
            select: () => ({ eq: () => ({ eq: () => ({ gte: () => ({ order: async () => ({ data: member ? [member] : [], error: null }) }) }) }) }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        if (table === 'leads') {
          return {
            update: () => ({ eq: () => ({ eq: () => ({ is: () => ({ is: async () => ({ error: null }) }) }) }) }),
          };
        }
        return null;
      },
    };
  }

  function makeReq() {
    return new Request('http://localhost/api/register', {
      method: 'POST',
      body: JSON.stringify({
        event_id: 'E1', name: 'Asha', phone: '9876543210', email: 'a@b.com',
        seats: 1, custom_answers: {}, payment_status: 'pending',
      }),
    });
  }

  const ctx = { waitUntil: (p: Promise<unknown>) => p } as any;

  it('blocks non-member from registering for guild-exclusive event', async () => {
    (getSupabase as any).mockReturnValue(buildSupabaseMock({ eventExclusive: true, isMember: false }));
    const res = await handleRegister(makeReq(), mockEnv(), ctx);
    expect(res.status).toBe(403);
    const body = await res.json() as { success: boolean; error: string };
    expect(body.success).toBe(false);
    expect(body.error).toBe('guild_path_required');
  });

  it('allows active member to register for guild-exclusive event', async () => {
    (getSupabase as any).mockReturnValue(buildSupabaseMock({ eventExclusive: true, isMember: true }));
    const res = await handleRegister(makeReq(), mockEnv(), ctx);
    expect(res.status).toBe(200);
    // Free and confirmed, so they're sent straight to a WhatsApp group.
    expect(await res.json()).toMatchObject({ payment_mode: 'free', whatsapp_group: { for_event: false } });
  });

  it('allows non-member to register for non-exclusive event', async () => {
    (getSupabase as any).mockReturnValue(buildSupabaseMock({ eventExclusive: false, isMember: false }));
    const res = await handleRegister(makeReq(), mockEnv(), ctx);
    expect(res.status).toBe(200);
  });

  it('does not create a user row when 403ing a non-member for exclusive event', async () => {
    let userInsertCalled = false;
    const mock = buildSupabaseMock({ eventExclusive: true, isMember: false });
    const origFrom = mock.from;
    mock.from = (table: string) => {
      if (table === 'users') {
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
          insert: () => { userInsertCalled = true; return { select: () => ({ single: async () => ({ data: { id: 'U1' }, error: null }) }) }; },
        };
      }
      return origFrom(table);
    };
    (getSupabase as any).mockReturnValue(mock);
    const res = await handleRegister(makeReq(), mockEnv(), ctx);
    expect(res.status).toBe(403);
    expect(userInsertCalled).toBe(false);
  });
});

describe('handleRegister differential pricing', () => {
  function buildMock(capture: { insert: any }) {
    return {
      from: (table: string) => {
        if (table === 'events') return {
          select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: {
            id: 'E1', name: 'Test', date: '2026-06-01', venue_name: 'V', venue_area: null,
            price: 500, capacity: 10, price_includes: null, is_published: true,
            guild_path_exclusive: false,
            custom_questions: [
              { id: 'table', label: 'Table', type: 'radio', required: true,
                options: [{ value: 'Standard' }, { value: 'VIP', price: 800 }] },
            ],
          }, error: null }) }) }) }),
        };
        if (table === 'registrations') return {
          select: () => ({ eq: () => ({ neq: async () => ({ data: [], error: null }) }) }),
          insert: (row: any) => { capture.insert = row; return { select: () => ({ single: async () => ({ data: { id: 'R1' }, error: null }) }) }; },
        };
        if (table === 'users') return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
          insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'U1' }, error: null }) }) }),
        };
        if (table === 'guild_path_members') return {
          select: () => ({ eq: () => ({ eq: () => ({ gte: () => ({ order: async () => ({ data: [], error: null }) }) }) }) }),
        };
        if (table === 'leads') return {
          update: () => ({ eq: () => ({ eq: () => ({ is: () => ({ is: async () => ({ error: null }) }) }) }) }),
        };
        return null;
      },
    };
  }

  it('charges the option price instead of the base price', async () => {
    const capture = { insert: null as any };
    (getSupabase as any).mockReturnValue(buildMock(capture));
    const req = new Request('http://localhost/api/register', {
      method: 'POST',
      body: JSON.stringify({
        event_id: 'E1', name: 'Asha', phone: '9876543210', email: 'a@b.com',
        seats: 2, custom_answers: { table: 'VIP' }, payment_status: 'pending',
      }),
    });
    const ctx = { waitUntil: (p: Promise<unknown>) => p } as any;
    const res = await handleRegister(req, mockEnv(), ctx);
    expect(res.status).toBe(200);
    expect(capture.insert.total_amount).toBe(1600); // 800 * 2 seats
  });

  it('falls back to base price when the unpriced option is chosen', async () => {
    const capture = { insert: null as any };
    (getSupabase as any).mockReturnValue(buildMock(capture));
    const req = new Request('http://localhost/api/register', {
      method: 'POST',
      body: JSON.stringify({
        event_id: 'E1', name: 'Asha', phone: '9876543210', email: 'a@b.com',
        seats: 1, custom_answers: { table: 'Standard' }, payment_status: 'pending',
      }),
    });
    const ctx = { waitUntil: (p: Promise<unknown>) => p } as any;
    await handleRegister(req, mockEnv(), ctx);
    expect(capture.insert.total_amount).toBe(500);
  });

  it('does not let a public caller confirm a positive payment', async () => {
    const capture = { insert: null as any };
    (getSupabase as any).mockReturnValue(buildMock(capture));
    const req = new Request('http://localhost/api/register', {
      method: 'POST',
      body: JSON.stringify({
        event_id: 'E1', name: 'Asha', phone: '9876543210', email: 'a@b.com',
        seats: 1, custom_answers: { table: 'Standard' }, payment_status: 'confirmed',
      }),
    });
    const ctx = { waitUntil: (p: Promise<unknown>) => p } as any;

    const response = await handleRegister(req, mockEnv(), ctx);

    expect(response.status).toBe(200);
    expect(capture.insert.payment_status).toBe('pending');
    expect(await response.json()).not.toHaveProperty('whatsapp_group');
  });
});

describe('handleRegister option capacity', () => {
  // Game option capped at 4 seats; `taken` of them are booked already.
  function buildMock(taken: number, capture: { insert: any }) {
    const rows = Array.from({ length: taken }, () => ({ seats: 1, custom_answers: { game: 'Pergola' } }));
    return {
      from: (table: string) => {
        if (table === 'events') return {
          select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: {
            id: 'E1', name: 'Mind Games', date: '2026-06-01', venue_name: 'V', venue_area: null,
            price: 450, capacity: 10, price_includes: null, is_published: true,
            guild_path_exclusive: false,
            custom_questions: [
              { id: 'game', label: 'Which game?', type: 'radio', required: true,
                options: [{ value: 'Pergola', capacity: 4 }, { value: 'Scythe', capacity: 6 }] },
            ],
          }, error: null }) }) }) }),
        };
        if (table === 'registrations') return {
          select: () => ({ eq: () => ({ neq: async () => ({ data: rows, error: null }) }) }),
          insert: (row: any) => { capture.insert = row; return { select: () => ({ single: async () => ({ data: { id: 'R1' }, error: null }) }) }; },
        };
        if (table === 'users') return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
          insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'U1' }, error: null }) }) }),
        };
        if (table === 'guild_path_members') return {
          select: () => ({ eq: () => ({ eq: () => ({ gte: () => ({ order: async () => ({ data: [], error: null }) }) }) }) }),
        };
        if (table === 'leads') return {
          update: () => ({ eq: () => ({ eq: () => ({ is: () => ({ is: async () => ({ error: null }) }) }) }) }),
        };
        return null;
      },
    };
  }

  async function register(taken: number, seats: number, capture = { insert: null as any }) {
    (getSupabase as any).mockReturnValue(buildMock(taken, capture));
    const req = new Request('http://localhost/api/register', {
      method: 'POST',
      body: JSON.stringify({
        event_id: 'E1', name: 'Asha', phone: '9876543210', email: 'a@b.com',
        seats, custom_answers: { game: 'Pergola' }, payment_status: 'pending',
      }),
    });
    return handleRegister(req, mockEnv(), { waitUntil: (p: Promise<unknown>) => p } as any);
  }

  it('refuses more seats than the option has left, and says how many it has', async () => {
    const capture = { insert: null as any };
    const res = await register(3, 2, capture);
    expect(res.status).toBe(400);
    const { error } = await res.json() as { error: string };
    expect(error).toBe('Only 1 spot left for "Pergola" — book 1 seat or pick another option.');
    // The MCP register tool reads "spots remaining" as "event full".
    expect(error).not.toMatch(/spots remaining/i);
    expect(capture.insert).toBeNull();
  });

  it('takes a booking that exactly fills the option', async () => {
    const capture = { insert: null as any };
    const res = await register(3, 1, capture);
    expect(res.status).toBe(200);
    expect(capture.insert.seats).toBe(1);
    expect(capture.insert.email_status).toBe('sending');
    expect(sendEventRegistrationEmailTracked).toHaveBeenCalledWith(
      expect.anything(),
      'R1',
      expect.objectContaining({ to: 'a@b.com', name: 'Asha' }),
      expect.anything(),
    );
  });

  it('calls a full option full', async () => {
    const res = await register(4, 1);
    expect(res.status).toBe(400);
    expect((await res.json() as { error: string }).error).toBe('"Pergola" is full — please pick another option.');
  });

  it('calls an admin-overbooked option full rather than counting below zero', async () => {
    const res = await register(5, 1);
    expect((await res.json() as { error: string }).error).toBe('"Pergola" is full — please pick another option.');
  });
});

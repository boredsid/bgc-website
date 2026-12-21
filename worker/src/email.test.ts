import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  sendBookingSeatsCancelledEmail,
  sendDdSubmissionEmail,
  sendEventRegistrationEmail,
  sendEventRegistrationEmailTracked,
  type EventEmailPayload,
} from './email';
import type { Env } from './index';
import { ATTEMPT_TIMEOUT_MS, CONCURRENT_RETRY_DELAY_MS, RETRY_DELAY_MS } from './resend';

const RESEND_URL = 'https://api.resend.com/emails';

const PAYLOAD: EventEmailPayload = {
  to: 'asha@example.com',
  name: 'Asha',
  event: {
    name: 'Witching Hours',
    date: '2026-10-31T12:30:00+00:00',
    end_date: null,
    is_all_day: false,
    venue_name: 'Don’t Tell Mama',
    venue_area: 'HSR Layout',
    price_includes: null,
  },
  seats: 1,
  total_amount: 450,
  discount_applied: null,
  custom_questions: [],
  upi: { id: 'suranjanadatta24-1@okaxis', payee_name: 'Board Game Company' },
  payment_url: 'https://boardgamecompany.in/pay?amount=450&for=Witching%20Hours',
};

function env(overrides: Partial<Env> = {}): Env {
  return {
    RESEND_API_KEY: 're_key',
    ...overrides,
  } as unknown as Env;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function resendFetch(handler: (init?: RequestInit) => Promise<Response>) {
  return vi.fn((url: string, init?: RequestInit) => {
    if (url !== RESEND_URL) return Promise.reject(new Error(`unexpected fetch to ${url}`));
    return handler(init);
  });
}

function hang(signal?: AbortSignal | null): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted', 'AbortError')));
  });
}

function urls(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls.map((call) => call[0] as string);
}

let logs: string[];

beforeEach(() => {
  vi.useFakeTimers();
  logs = [];
  const capture = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // No log line, in any scenario, may carry a recipient's address.
  expect(logs.join('\n')).not.toContain('asha@example.com');
});

describe('Resend email delivery', () => {
  it('sends through Resend and logs the Resend id', async () => {
    const fetchMock = resendFetch(async () => json(200, { id: 're_abc' }));
    vi.stubGlobal('fetch', fetchMock);

    await sendEventRegistrationEmail(PAYLOAD, env());

    expect(urls(fetchMock)).toEqual([RESEND_URL]);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.subject).toBe("[BGC] You're registered for Witching Hours!");
    expect(body.to).toEqual(['asha@example.com']);
    expect(body.html).toContain("You're registered, Asha!");
    expect(logs).toEqual(['[email] sent via resend type=event_registration id=re_abc']);
  });

  it('trims a stray newline from the pasted API key', async () => {
    const fetchMock = resendFetch(async () => json(200, { id: 're_abc' }));
    vi.stubGlobal('fetch', fetchMock);

    await sendEventRegistrationEmail(PAYLOAD, env({ RESEND_API_KEY: 're_key\n' }));

    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer re_key');
  });

  it('retries cleanly when Resend was still finishing a timed-out attempt', async () => {
    const fetchMock = vi.fn()
      .mockImplementationOnce((_url: string, init?: RequestInit) => hang(init?.signal))
      .mockResolvedValueOnce(json(409, { name: 'concurrent_idempotent_requests', message: 'still processing' }))
      .mockResolvedValueOnce(json(200, { id: 're_first' }));
    vi.stubGlobal('fetch', fetchMock);

    const pending = sendEventRegistrationEmail(PAYLOAD, env());
    await vi.advanceTimersByTimeAsync(ATTEMPT_TIMEOUT_MS + RETRY_DELAY_MS + CONCURRENT_RETRY_DELAY_MS);
    await pending;

    expect(urls(fetchMock)).toEqual([RESEND_URL, RESEND_URL, RESEND_URL]);
    expect(logs).toEqual(['[email] sent via resend type=event_registration id=re_first']);
  });

  it('logs and skips without throwing when RESEND_API_KEY is missing', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(sendEventRegistrationEmail(PAYLOAD, env({ RESEND_API_KEY: '' }))).resolves.toBeUndefined();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(logs.join('\n')).toContain('RESEND_API_KEY is not set; email not sent type=event_registration');
  });

  it('logs and never throws when the template cannot be rendered', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const broken = { ...PAYLOAD, event: { ...PAYLOAD.event, date: 'not a date' } };

    await expect(sendEventRegistrationEmail(broken, env())).resolves.toBeUndefined();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(logs[0]).toBe('[email] could not render event_registration: Invalid date');
  });

  it('logs email not sent when Resend rejects a request', async () => {
    const fetchMock = resendFetch(async () => json(403, { name: 'validation_error', message: 'The domain is not verified' }));
    vi.stubGlobal('fetch', fetchMock);

    await sendEventRegistrationEmail(PAYLOAD, env());

    expect(urls(fetchMock)).toEqual([RESEND_URL]);
    expect(logs).toEqual([
      '[email] email not sent type=event_registration status=403 validation_error: The domain is not verified',
    ]);
  });

  it('notes ambiguous outcome on 5xx failures after retrying', async () => {
    const fetchMock = resendFetch(async () => json(503, { name: 'internal_server_error', message: 'down' }));
    vi.stubGlobal('fetch', fetchMock);

    const pending = sendEventRegistrationEmail(PAYLOAD, env());
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    await pending;

    expect(urls(fetchMock)).toEqual([RESEND_URL, RESEND_URL]);
    expect(logs.join('\n')).toContain('email not sent type=event_registration status=503');
    expect(logs.join('\n')).toContain('(outcome unknown)');
  });

  it('finishes well inside the 30s waitUntil window when Resend hangs', async () => {
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => hang(init?.signal));
    vi.stubGlobal('fetch', fetchMock);
    let settled = false;

    const pending = sendEventRegistrationEmail(PAYLOAD, env()).then(() => { settled = true; });
    const total = ATTEMPT_TIMEOUT_MS * 2 + RETRY_DELAY_MS;
    await vi.advanceTimersByTimeAsync(total);
    expect(settled).toBe(true);
    await pending;

    expect(total).toBeLessThan(20_000);
    expect(urls(fetchMock)).toEqual([RESEND_URL, RESEND_URL]);
    expect(logs.join('\n')).toContain('email not sent type=event_registration');
  });

  it('keeps recipient addresses out of logs when Resend quotes them back', async () => {
    vi.stubGlobal('fetch', resendFetch(async () => json(422, { name: 'validation_error', message: 'Invalid `to`: asha@example.com' })));

    await sendEventRegistrationEmail(PAYLOAD, env());

    expect(logs.join('\n')).toContain('Invalid `to`: <email>');
  });

  it("sends the Demon's Draft notification as text with the script attached", async () => {
    const fetchMock = resendFetch(async () => json(200, { id: 're_dd' }));
    vi.stubGlobal('fetch', fetchMock);

    await sendDdSubmissionEmail({
      to: ['one@example.com', 'two@example.com'],
      name: 'Zoë',
      phone: '9876543210',
      email: 'zoe@example.com',
      script_json: [{ id: '_meta', name: 'Draft' }],
      submission_id: 'abc',
    }, env());

    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.to).toEqual(['one@example.com', 'two@example.com']);
    expect(body.subject).toBe("Demon's Draft submission — Zoë");
    expect(body.html).toBeUndefined();
    expect(body.text).toContain('Submission ID: abc');
    expect(body.attachments[0].filename).toBe('script-abc.json');
    expect(body.tags).toEqual([{ name: 'type', value: 'dd_submission' }]);
  });

  it('sends the booking_seats_cancelled update email natively through Resend', async () => {
    const fetchMock = resendFetch(async () => json(200, { id: 're_partial' }));
    vi.stubGlobal('fetch', fetchMock);

    await sendBookingSeatsCancelledEmail({
      to: 'asha@example.com',
      name: 'Asha',
      event: {
        name: 'Witching Hours',
        date: '2026-10-31T12:30:00+00:00',
        end_date: null,
        is_all_day: false,
        venue_name: 'Don’t Tell Mama',
        venue_area: 'HSR Layout',
      },
      seats_cancelled: 2,
      seats_remaining: 1,
      refund_mode: 'credit',
      credit_amount_inr: 900,
      cash_refund_paise: 0,
    }, env());

    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.tags).toEqual([{ name: 'type', value: 'booking_seats_cancelled' }]);
    expect(body.subject).toContain('1 seat confirmed');
    expect(logs).toEqual(['[email] sent via resend type=booking_seats_cancelled id=re_partial']);
  });
});

describe('sendEventRegistrationEmailTracked', () => {
  function mockSupabase(updateError: unknown = null) {
    const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    const supabase = {
      from: (table: string) => {
        expect(table).toBe('registrations');
        return {
          update: (patch: Record<string, unknown>) => ({
            eq: async (_col: string, id: string) => {
              updates.push({ id, patch });
              return { error: updateError };
            },
          }),
        };
      },
    } as any;
    return { supabase, updates };
  }

  it('records sent status and timestamp when Resend succeeds', async () => {
    vi.setSystemTime(new Date('2026-12-13T09:00:00.000Z'));
    vi.stubGlobal('fetch', resendFetch(async () => json(200, { id: 're_123' })));
    const { supabase, updates } = mockSupabase();

    const result = await sendEventRegistrationEmailTracked(supabase, 'reg-1', PAYLOAD, env());

    expect(result).toEqual({ ok: true, provider: 'resend' });
    expect(updates).toEqual([{
      id: 'reg-1',
      patch: {
        email_status: 'sent',
        email_sent_at: '2026-12-13T09:00:00.000Z',
        email_error: null,
      },
    }]);
  });

  it('records failed status with redacted error when Resend delivery fails', async () => {
    vi.stubGlobal('fetch', resendFetch(async () => json(422, { name: 'validation_error', message: 'Invalid to: asha@example.com' })));
    const { supabase, updates } = mockSupabase();

    const result = await sendEventRegistrationEmailTracked(supabase, 'reg-3', PAYLOAD, env());

    expect(result.ok).toBe(false);
    expect(updates).toHaveLength(1);
    expect(updates[0].id).toBe('reg-3');
    expect(updates[0].patch.email_status).toBe('failed');
    expect(String(updates[0].patch.email_error)).toContain('validation_error');
    expect(String(updates[0].patch.email_error)).not.toContain('asha@example.com');
  });

  it('records failed status without throwing when RESEND_API_KEY is missing', async () => {
    const { supabase, updates } = mockSupabase();

    const result = await sendEventRegistrationEmailTracked(
      supabase,
      'reg-4',
      PAYLOAD,
      env({ RESEND_API_KEY: '' }),
    );

    expect(result).toEqual({ ok: false, error: 'Email service not configured' });
    expect(updates).toEqual([{
      id: 'reg-4',
      patch: {
        email_status: 'failed',
        email_error: 'Email service not configured',
      },
    }]);
  });

  it('does not throw if updating the registration row fails', async () => {
    vi.stubGlobal('fetch', resendFetch(async () => json(200, { id: 're_ok' })));
    const { supabase } = mockSupabase({ message: 'db temporarily unavailable' });

    const result = await sendEventRegistrationEmailTracked(supabase, 'reg-5', PAYLOAD, env());

    expect(result).toEqual({ ok: true, provider: 'resend' });
    expect(logs.join('\n')).toContain('failed to update registration email status');
  });
});

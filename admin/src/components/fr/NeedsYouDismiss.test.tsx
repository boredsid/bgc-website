import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Toaster, toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SummaryProvider } from '@/lib/summary';
import { dismissedBy, formatDayLabel, listOf, uncheckedNames } from '@/lib/needsYou';
import type { Need } from '@/lib/types';
import Dashboard from '@/pages/Dashboard';
import EventsList from '@/pages/EventsList';
import { NeedsYouSection } from './NeedsYouSection';

// A small stand-in for the Worker, so each test runs the whole loop: tap, save, reload.
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
let needs: any;
let dismissed: Map<string, { by: string; at: string }>;
let posts: Array<{ path: string; body: any }>;
let failing: Set<string>;

const need = (key: string, seen_at: string | null = ago(HOUR), state = ''): Need => ({ key, seen_at, state, dismissed: null });
const summary = () => {
  const marked = JSON.parse(JSON.stringify(needs), (_k, v) => (v && typeof v === 'object' && 'seen_at' in v && 'key' in v
    ? { ...v, dismissed: dismissed.get(v.key) ?? null } : v));
  return { upcoming: [], past: [], latest_bookings: [], needs_you: { total: 0, rooms: { events: 0, people: 0, money: 0 }, ...marked } };
};

beforeEach(() => {
  sessionStorage.clear();
  needs = { late_payments: [], failed_refunds: [], disputes: [], enquiries: [], corporate_follow_ups: null, waitlist_groups: [], new_members: [], drop_off_groups: [], instagram_chats: null, online_events: null, unchecked: [] };
  dismissed = new Map(); posts = []; failing = new Set();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url).replace(/^.*\/api\/admin\//, '');
    if (failing.has(path)) return new Response(JSON.stringify({ error: 'The server is down' }), { status: 500 });
    const body = init?.body ? JSON.parse(init.body as string) : null;
    if (body) posts.push({ path, body });
    if (path === 'needs-you/dismiss') for (const i of body.items) dismissed.set(i.key, { by: 'asha@example.com', at: ago(0) });
    if (path === 'needs-you/restore') for (const k of body.keys) dismissed.delete(k);
    if (path === 'summary') return new Response(JSON.stringify(summary()));
    return new Response(JSON.stringify({ ok: true }));
  }));
});
afterEach(() => { toast.dismiss(); vi.unstubAllGlobals(); });

const open = (element: React.ReactNode, at = '/') => render(
  <MemoryRouter initialEntries={[at]}><SummaryProvider>{element}</SummaryProvider><Toaster /></MemoryRouter>,
);
const button = (name: RegExp | string) => screen.getByRole('button', { name });

const enquiry = (id: string, company = 'Peepal Labs', extra: object = {}) => ({
  id, company, team_size: 45, preferred_month: '2027-02-01', venue: 'our_office', budget_band: '1l_2l', created_at: ago(2 * HOUR), need: need(`enquiry:${id}`), ...extra,
});
const refund = (extra: object = {}) => ({
  razorpay_refund_id: 'rfnd_1', razorpay_payment_id: 'pay_1', amount_paise: 45_000, owed_paise: 45_000, refundable_paise: 90_000, created_at: ago(HOUR),
  name: 'Karthik Rao', phone: '9845012345', item: 'Sunday Strategy', method: 'upi', acquirer_rrn: '123456789012', need: need('refund:rfnd_1'), ...extra,
});
const member = (id: string, name: string, extra: object = {}) => ({
  id, name, phone: '9845099999', plan_label: 'Adventurer', plan_color: '#FFD166', expires_at: '2027-03-31', paid_at: ago(HOUR), renewed: false, need: need(`member:${id}`), ...extra,
});
const late = (extra: object = {}) => ({
  id: 'lp1', razorpay_payment_id: 'pay_2', amount_paise: 45_000, convenience_fee_paise: 0, created_at: ago(HOUR), method: 'upi', acquirer_rrn: null,
  registration_id: 'reg1', event_capacity: 10, event_taken: 10, registrations: { id: 'reg1', name: 'Ananya Rao', seats: 1, events: { name: 'Friday Board Games' } },
  need: need('late_payment:lp1'), ...extra,
});

describe('dismissing', () => {
  it('hides a callout for everyone, says so, and undoes it', async () => {
    needs.enquiries = [enquiry('e1')];
    open(<Dashboard />);
    await screen.findByText('Peepal Labs wants an event for 45 people');
    expect(screen.getByText('February 2027 · At their office · ₹1 – 2 lakh')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open lead' })).toHaveAttribute('href', '/events/corporate?lead=e1');

    fireEvent.click(button('Dismiss: new lead from Peepal Labs'));
    expect(await screen.findByText('All clear. Nothing needs you right now.')).toBeInTheDocument();
    expect(await screen.findByText('Dismissed for everyone')).toBeInTheDocument();
    expect(posts).toEqual([{ path: 'needs-you/dismiss', body: { items: [{ key: 'enquiry:e1', seen_at: needs.enquiries[0].need.seen_at, state: '' }] } }]);

    fireEvent.click(button('Undo'));
    expect(await screen.findByText('Peepal Labs wants an event for 45 people')).toBeInTheDocument();
    await waitFor(() => expect(dismissed.size).toBe(0));
  });

  it('folds every corporate follow-up into one row, and dismisses them together', async () => {
    const day = (n: number) => new Date(Date.now() + 5.5 * HOUR + n * 24 * HOUR).toISOString().slice(0, 10);
    needs.corporate_follow_ups = { count: 5, companies: ['Acme', 'Birch', 'Cedar'], oldest_due: day(-1), need: need('corporate_followups') };
    needs.enquiries = [enquiry('e1', 'Kite', { team_size: null })];
    open(<Dashboard />);
    expect(await screen.findByText('5 corporate follow-ups are due')).toBeInTheDocument();
    expect(screen.getByText(/^Acme, Birch, Cedar and 2 more · Oldest was due /)).toBeInTheDocument();
    expect(screen.getByText('Kite wants an event')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open follow-ups' })).toHaveAttribute('href', '/events/corporate');

    fireEvent.click(button('Dismiss: corporate follow-ups'));
    await waitFor(() => expect(screen.queryByText('5 corporate follow-ups are due')).toBeNull());
    expect(posts[0].body.items).toMatchObject([{ key: 'corporate_followups' }]);

    needs.corporate_follow_ups = { count: 1, companies: ['Dash'], oldest_due: day(0), need: need('corporate_followups', ago(0)) };
    dismissed.clear();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(await screen.findByText('Follow up with Dash')).toBeInTheDocument();
    expect(screen.getByText('Due today')).toBeInTheDocument();
  });

  it('puts the callout back when the save fails', async () => {
    needs.enquiries = [enquiry('e1')];
    failing.add('needs-you/dismiss');
    open(<Dashboard />);
    fireEvent.click(await screen.findByRole('button', { name: /^Dismiss: new lead/ }));
    expect(await screen.findByText('The server is down')).toBeInTheDocument();
    expect(screen.getByText('Peepal Labs wants an event for 45 people')).toBeInTheDocument();
    expect(screen.queryByText('Dismissed for everyone')).toBeNull();
  });

  it('lists what was dismissed and by whom, with a way back', async () => {
    needs.enquiries = [enquiry('e1'), enquiry('e2', 'Juniper Works')];
    needs.new_members = [member('m1', 'Ishaan Verma'), member('m2', 'Farah')];
    const at = ago(2 * HOUR);
    for (const key of ['enquiry:e1', 'member:m1', 'member:m2']) dismissed.set(key, { by: 'nikhil.k@example.com', at });
    open(<Dashboard />);
    expect(await screen.findByText('Juniper Works wants an event for 45 people')).toBeInTheDocument();
    expect(screen.queryByText(/Peepal Labs/)).toBeNull();

    fireEvent.click(button('Dismiss: new lead from Juniper Works'));
    await screen.findByText('Dismissed for everyone');
    fireEvent.click(button('3 dismissed'));
    await waitFor(() => expect(screen.queryByText('Dismissed for everyone')).toBeNull());
    const sheet = within(await screen.findByRole('dialog', { name: 'Dismissed' }));
    expect(sheet.getAllByText('By Nikhil, 2 hours ago')).toHaveLength(2);
    fireEvent.click(sheet.getByRole('button', { name: 'Put back: 2 Guild memberships' }));
    await waitFor(() => expect(posts[1]).toEqual({ path: 'needs-you/restore', body: { keys: ['member:m1', 'member:m2'] } }));
    await waitFor(() => expect(sheet.queryByText('2 Guild memberships')).toBeNull());
    expect(sheet.getByText('New lead, Peepal Labs')).toBeInTheDocument();
  });

  it('asks before hiding money, and says what stays unsettled', async () => {
    needs.late_payments = [late()];
    open(<Dashboard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss: Ananya’s late payment' }));
    let dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Ananya has no seat and no refund yet')).toBeInTheDocument();
    expect(dialog.getByText(/Razorpay keeps holding the ₹450\./)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Keep it here' }));
    expect(posts).toEqual([]);
    expect(button('Dismiss: Ananya’s late payment')).toBeInTheDocument();

    fireEvent.click(button('Dismiss: Ananya’s late payment'));
    dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'Dismiss anyway' }));
    expect(await screen.findByText('All clear. Nothing needs you right now.')).toBeInTheDocument();
    await waitFor(() => expect(posts).toHaveLength(1));
  });

  it('promises a chargeback will come back only when it will', async () => {
    const dispute = { id: 'd1', razorpay_dispute_id: 'disp_1', razorpay_payment_id: 'pay_3', amount_paise: 60_000, respond_by: '2031-01-09T00:00:00Z', registrations: null, guild_path_members: null };
    needs.disputes = [{ ...dispute, need: need('dispute:d1', ago(HOUR), 'chargeback|123|') }];
    const { unmount } = open(<Dashboard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss: ₹600 chargeback' }));
    expect(screen.getByText(/comes back two days before the deadline/)).toBeInTheDocument();
    unmount();
    needs.disputes[0].need.state = 'chargeback|123|due';
    open(<Dashboard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss: ₹600 chargeback' }));
    expect(screen.queryByText(/comes back/)).toBeNull();
    expect(screen.getByText('You’ll still find it in Payments & refunds.')).toBeInTheDocument();
  });

  it('has nothing to dismiss on an event page, or from an older Worker', () => {
    const p = late({ need: { ...need('late_payment:lp1'), dismissed: { by: 'a@b.c', at: ago(0) } } }) as any;
    const { unmount } = open(<NeedsYouSection latePayments={[p]} dismissible={false} />);
    expect(screen.getByText(/after Friday Board Games filled/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /dismiss/i })).toBeNull();
    unmount();
    open(<NeedsYouSection latePayments={[late({ need: undefined }) as any]} />);
    expect(screen.getByText(/after Friday Board Games filled/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /dismiss/i })).toBeNull();
  });
});

describe('the new callouts', () => {
  it('starts a second refund on what failed, not on the whole payment', async () => {
    needs.failed_refunds = [refund()];
    open(<Dashboard />);
    expect(await screen.findByText(/refund didn’t go through/)).toHaveTextContent('Karthik’s ₹450 refund didn’t go through');
    expect(screen.getByText('For Sunday Strategy. The money is back with BGC, and Karthik hasn’t been emailed.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Message Karthik' }).getAttribute('href')).toContain('919845012345');
    fireEvent.click(button('Refund again'));
    expect(await screen.findByDisplayValue('450')).toBeInTheDocument();
  });

  it('copes with a refund that has no name or phone', async () => {
    needs.failed_refunds = [refund({ name: null, phone: null, item: null })];
    open(<Dashboard />);
    expect(await screen.findByText(/refund didn’t go through/)).toHaveTextContent('A ₹450 refund didn’t go through');
    expect(screen.queryByRole('link', { name: /Message/ })).toBeNull();
  });

  it('says when a held payment’s refund already failed', async () => {
    needs.late_payments = [late({ failed_refund: refund() })];
    open(<Dashboard />);
    expect(await screen.findByText('A refund was tried and didn’t go through.')).toBeInTheDocument();
  });

  it('shows one membership in full and folds several, dismissing them together', async () => {
    needs.new_members = [member('m1', 'Ishaan Verma', { renewed: true })];
    const { unmount } = open(<Dashboard />);
    expect(await screen.findByText('Ishaan renewed their Guild membership')).toBeInTheDocument();
    expect(screen.getByText('Adventurer until 31 Mar 2027')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Say hello on WhatsApp' })).toBeInTheDocument();
    unmount();

    needs.new_members.push(member('m2', 'Farah'), member('m3', 'Dev', { paid_at: ago(24 * HOUR) }));
    open(<Dashboard />);
    const row = await screen.findByRole('button', { name: /^People · Guild/ });
    expect(row).toHaveTextContent('Ishaan, Farah and 1 more, since yesterday');
    fireEvent.click(row);
    expect(screen.getByRole('link', { name: /Ishaan Verma.*Renewed, Adventurer until/ })).toHaveAttribute('href', '/people/guild/m1');
    fireEvent.click(button('Dismiss: 3 new Guild memberships'));
    await waitFor(() => expect(posts[0].body.items).toHaveLength(3));
  });

  it('counts only new drop-offs once the earlier ones were dismissed', async () => {
    const group = (id: string, extra: object) => ({
      event_id: id, event_name: `Event ${id}`, event_date: '2031-01-09T10:00:00Z', is_full: false, count: 5, checkout_count: 4, leads: [], suggested_event: null, need: need(`drop_offs:${id}`), ...extra,
    });
    needs.drop_off_groups = [group('v1', { fresh_count: 1, fresh_checkout_count: 0 }), group('v2', { fresh_count: 2, fresh_checkout_count: 1 })];
    open(<Dashboard />);
    expect(await screen.findByRole('button', { name: /^People · Drop-offs/ })).toHaveTextContent('3 drop-offsAcross 2 events · 1 reached checkout');
  });
});

describe('when something doesn’t load', () => {
  it('names it instead of saying all clear, and tries again', async () => {
    needs.unchecked = ['refunds', 'enquiries'];
    open(<Dashboard />);
    expect(await screen.findByText('Failed refunds and new corporate leads didn’t load')).toBeInTheDocument();
    expect(screen.queryByText(/All clear/)).toBeNull();
    needs.unchecked = [];
    fireEvent.click(button('Try again'));
    expect(await screen.findByText(/All clear/)).toBeInTheDocument();
  });

  it('claims nothing at all when Home itself didn’t load', async () => {
    failing.add('summary');
    open(<Dashboard />);
    expect(await screen.findByText('Home didn’t load')).toBeInTheDocument();
    expect(screen.queryByText(/All clear|No upcoming events/)).toBeNull();
    failing.clear();
    fireEvent.click(button('Try again'));
    expect(await screen.findByText(/All clear/)).toBeInTheDocument();
  });

  it('keeps each room to its own checks', () => {
    expect(uncheckedNames(['refunds', 'instagram', 'enquiries'], 'people')).toBe('Instagram chats');
    expect(uncheckedNames(['refunds', 'instagram'], 'money')).toBe('Failed refunds');
    expect(uncheckedNames(['enquiries'], 'money')).toBeNull();
    expect(uncheckedNames(undefined, 'all')).toBeNull();
  });
});

describe('other pages', () => {
  it('shows new enquiries on the phone Events page, dismissed or not', async () => {
    needs.enquiries = [enquiry('e1')];
    open(<EventsList />);
    const chip = await screen.findByText('1 new');
    expect(chip.closest('a')).toHaveAttribute('href', '/events/corporate');
    expect(chip.className).toContain('#F47B20');
    dismissed.set('enquiry:e1', { by: 'a@b.c', at: ago(0) });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(screen.getByText('1 new').className).not.toContain('#F47B20'));
  });
});

it('words days, lists and names plainly', () => {
  const now = Date.parse('2026-12-30T12:00:00+05:30'); // a Wednesday
  expect(formatDayLabel('2026-12-30T00:30:00+05:30', now)).toBe('today');
  expect(formatDayLabel('2026-12-29T23:30:00+05:30', now)).toBe('yesterday');
  expect(formatDayLabel('2026-12-28T09:00:00+05:30', now)).toBe('Monday');
  expect(formatDayLabel('2026-12-20T09:00:00+05:30', now)).toBe('20 Dec');
  expect([listOf(['a']), listOf(['a', 'b']), listOf(['a', 'b', 'c'])]).toEqual(['a', 'a and b', 'a, b and c']);
  expect(dismissedBy('me@x.in', 'me@x.in')).toBe('you');
  expect(dismissedBy('nikhil96@x.in', 'me@x.in')).toBe('Nikhil');
});

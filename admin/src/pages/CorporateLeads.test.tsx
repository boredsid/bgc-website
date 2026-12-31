import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Toaster, toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CorporateLead } from '@/lib/corporateLead';
import { addDays } from '@/lib/corporateLead';
import { todayIstYmd } from '@/lib/guildPlan';
import CorporateLeads from './CorporateLeads';

const TODAY = todayIstYmd();
let leads: CorporateLead[];
let history: any[];
let posts: Array<{ method: string; path: string; body: any }>;
let failNext: string | null;

const lead = (id: string, company: string, fields: Partial<CorporateLead> = {}): CorporateLead => ({
  id, company, direction: 'outbound', channel: 'email', source: null, company_type: null, website: null, contact_name: null, contact_role: null,
  email: null, phone: null, team_size: null, preferred_month: null, venue: 'not_sure', budget_band: 'not_sure', message: null, why_now: null,
  mention: null, research_url: null, status: 'new', closed_reason: null, amount_inr: null, event_date: null, next_follow_up_on: null,
  last_contacted_at: null, replied_at: null, unanswered_count: 0, enquired_at: null, created_by: null,
  created_at: '2027-01-01T00:00:00Z', updated_at: '2027-01-01T00:00:00Z', past_client: null, ...fields,
});

beforeEach(() => {
  posts = []; history = []; failNext = null;
  leads = [
    lead('n1', 'Kite Labs', { direction: 'inbound', channel: 'website', team_size: 45, phone: '9845031207', email: 'priya@kite.in', contact_name: 'Priya Rao', enquired_at: new Date().toISOString() }),
    lead('d1', 'Acme', { status: 'contacted', next_follow_up_on: TODAY, last_contacted_at: '2027-01-05T03:30:00Z', unanswered_count: 1 }),
    lead('d2', 'Birch', { status: 'contacted', next_follow_up_on: addDays(TODAY, -2), last_contacted_at: '2027-01-05T03:30:00Z', unanswered_count: 3 }),
    lead('o1', 'Cedar', { why_now: 'Raised in November.' }),
    lead('l1', 'Dash', { status: 'lost', closed_reason: 'budget' }),
  ];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url).replace(/^.*\/api\/admin\/corporate-leads/, '');
    const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (!init?.method || init.method === 'GET') {
      if (!path) return reply({ leads });
      const found = leads.find((l) => `/${l.id}` === path);
      return found ? reply({ lead: found, history }) : reply({ error: 'That lead no longer exists.' }, 404);
    }
    const body = JSON.parse(init.body as string);
    posts.push({ method: init.method, path, body });
    if (failNext) { const error = failNext; failNext = null; return reply({ error }, 500); }
    const change = (ids: string[], fields: Partial<CorporateLead>) => {
      leads = leads.map((l) => (ids.includes(l.id) ? { ...l, ...fields, updated_at: new Date().toISOString() } : l));
      return leads.filter((l) => ids.includes(l.id));
    };
    if (path === '/log') {
      const status = ({ wrote: 'contacted', replied: 'talking', proposal: 'proposal_sent', booked: 'won', closed: 'lost', junk: 'junk', reopened: 'new' } as any)[body.kind];
      return reply({ leads: change(body.lead_ids, { ...(status ? { status } : {}), next_follow_up_on: body.follow_up_on ?? null, closed_reason: body.reason ?? null }) });
    }
    if (path === '/undo') return reply({ undone: body.lead_ids.length, leads: change(body.lead_ids, { status: 'contacted', next_follow_up_on: TODAY }) });
    if (init.method === 'POST') { leads = [lead(body.id, body.company, body), ...leads]; return reply({ lead: leads[0] }, 201); }
    return reply({ lead: change([path.slice(1)], body)[0] });
  }));
});
afterEach(() => { toast.dismiss(); vi.unstubAllGlobals(); });

function Where() {
  return <output>{useLocation().search}</output>;
}
const open = (at = '/events/corporate') => render(
  <MemoryRouter initialEntries={[at]}>
    <Routes><Route path="/events/corporate" element={<><CorporateLeads /><Where /></>} /></Routes>
    <Toaster />
  </MemoryRouter>,
);
const button = (name: RegExp | string) => screen.getByRole('button', { name });
const listed = () => within(screen.getByRole('list', { name: 'Leads' })).getAllByRole('listitem').map((li) => li.querySelector('span span')!.textContent);

describe('the list', () => {
  it('opens on what to do today, with someone waiting for an answer first', async () => {
    open();
    expect(await screen.findByText('Kite Labs')).toBeInTheDocument();
    expect(listed()).toEqual(['Kite Labs', 'Birch', 'Acme']);
    expect(screen.getByText('1 new').className).toContain('#F47B20');
    expect(button('To do 3')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(button('Not contacted 1'));
    expect(listed()).toEqual(['Cedar']);
    expect(screen.getByText('Raised in November.')).toBeInTheDocument();
  });

  it('narrows by who started it, and searches every list at once', async () => {
    open();
    await screen.findByText('Kite Labs');
    fireEvent.click(button('Outbound'));
    expect(listed()).toEqual(['Birch', 'Acme']);
    fireEvent.click(button('All'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'dash' } });
    expect(listed()).toEqual(['Dash']);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(screen.getByText('No lead matches “zzz”.')).toBeInTheDocument();
  });

  it('points to the companies not contacted when today is done', async () => {
    leads = [lead('o1', 'Cedar')];
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'See 1 not contacted yet' }));
    expect(listed()).toEqual(['Cedar']);
  });

  it('says so when it didn’t load, and tries again', async () => {
    const real = fetch;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'The server is down' }), { status: 500 })));
    open();
    expect(await screen.findByText('The server is down')).toBeInTheDocument();
    expect(screen.queryByText(/Nothing to do/)).toBeNull();
    vi.stubGlobal('fetch', real);
    fireEvent.click(button('Try again'));
    expect(await screen.findByText('Kite Labs')).toBeInTheDocument();
  });
});

describe('logging', () => {
  it('logs a message in two taps, picks the next date, and can be undone', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Log a message to Acme' }));
    expect(screen.getByLabelText('Follow up on')).toHaveValue(addDays(TODAY, 7));
    fireEvent.click(button('Log it'));
    expect(await screen.findByText(/^Logged for Acme\. Follow up /)).toBeInTheDocument();
    expect(posts[0]).toMatchObject({ path: '/log', body: { kind: 'wrote', lead_ids: ['d1'], happened_on: TODAY, follow_up_on: addDays(TODAY, 7) } });
    await waitFor(() => expect(listed()).toEqual(['Kite Labs', 'Birch']));

    fireEvent.click(button('Undo'));
    await waitFor(() => expect(listed()).toContain('Acme'));
    expect(posts[1]).toMatchObject({ path: '/undo', body: { action_id: posts[0].body.action_id, lead_ids: ['d1'] } });
  });

  it('keeps what was typed when a save fails, and sends the same tap again', async () => {
    failNext = 'The server is down';
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Log a message to Acme' }));
    fireEvent.click(screen.getByRole('radio', { name: 'LinkedIn' }));
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Second try' } });
    fireEvent.click(button('Log it'));
    expect(await screen.findByText('The server is down')).toBeInTheDocument();
    expect(screen.getByLabelText('Note (optional)')).toHaveValue('Second try');
    fireEvent.click(button('Log it'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts[1].body).toEqual(posts[0].body);
    expect(posts[1].body).toMatchObject({ channel: 'linkedin', note: 'Second try' });
  });

  it('logs one message for everyone picked', async () => {
    open();
    await screen.findByText('Kite Labs');
    fireEvent.click(button('Outbound'));
    fireEvent.click(button('Select'));
    expect(button('We wrote to them')).toBeDisabled();
    fireEvent.click(button('Select all 2'));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    fireEvent.click(button('We wrote to them'));
    expect(within(screen.getByRole('dialog')).getByText('2 leads: Birch, Acme')).toBeInTheDocument();
    fireEvent.click(button('Log it'));
    expect(await screen.findByText(/^Logged for 2 leads\./)).toBeInTheDocument();
    expect(posts[0].body.lead_ids).toEqual(['d2', 'd1']);
    expect(screen.queryByText(/selected/)).toBeNull();
  });
});

describe('one lead', () => {
  const sheet = async (name: string) => within(await screen.findByRole('dialog', { name }));

  it.each(['?lead=l1', '?enquiry=l1'])('opens from a link (%s), whichever list it is in', async (search) => {
    open(`/events/corporate${search}`);
    const panel = await sheet('Dash');
    expect(panel.getByText('Not going ahead')).toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: 'Reopen' }));
    await waitFor(() => expect(posts[0].body).toMatchObject({ kind: 'reopened', lead_ids: ['l1'] }));
    fireEvent.click(panel.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.querySelector('output')!.textContent).toBe('');
  });

  it('shows the contact, what they asked for and the history', async () => {
    history = [
      { id: 'h2', action_id: 'a2', kind: 'note', channel: null, body: 'Ask for Priya', details: {}, happened_at: '2027-01-06T06:30:00Z', created_by: 'asha@example.com', created_at: '' },
      { id: 'h1', action_id: 'a1', kind: 'enquiry', channel: 'website', body: null, details: { form: { contact_name: 'Priya Rao', team_size: 45, message: 'Offsite night' }, previous_contact: { name: 'Front desk' } }, happened_at: '2027-01-05T06:30:00Z', created_by: null, created_at: '' },
    ];
    open('/events/corporate?lead=n1');
    const panel = await sheet('Kite Labs');
    expect(panel.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', expect.stringContaining('wa.me/919845031207?text=Hi%20Priya'));
    expect(panel.getByRole('link', { name: 'Email' })).toHaveAttribute('href', expect.stringMatching(/^mailto:priya@kite\.in/));
    expect(await panel.findByText('Offsite night')).toBeInTheDocument();
    expect(panel.getByText('The contact before was Front desk.')).toBeInTheDocument();
    // Only the last thing logged can be taken back, and never the form itself.
    expect(panel.getAllByRole('button', { name: /^Undo/ })).toHaveLength(1);
    fireEvent.click(panel.getByRole('button', { name: 'Undo: Note' }));
    await waitFor(() => expect(posts[0]).toMatchObject({ path: '/undo', body: { action_id: 'a2', lead_ids: ['n1'] } }));
  });

  it('suggests closing after three tries, and never does it alone', async () => {
    open('/events/corporate?lead=d2');
    const panel = await sheet('Birch');
    expect(panel.getByText('We’ve written 3 times with no reply.')).toBeInTheDocument();
    expect(posts).toEqual([]);
    fireEvent.click(panel.getByRole('button', { name: 'Close as no reply' }));
    await waitFor(() => expect(posts[0].body).toMatchObject({ kind: 'closed', reason: 'no_reply' }));
  });

  it('asks why when closing, and when to try again for "not now"', async () => {
    open('/events/corporate?lead=d1');
    fireEvent.click((await sheet('Acme')).getByRole('button', { name: 'Not going ahead' }));
    const dialog = await sheet('Not going ahead');
    fireEvent.click(dialog.getByRole('button', { name: 'Close lead' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Pick why it’s not going ahead.');
    fireEvent.click(dialog.getByRole('radio', { name: 'Not now' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Close lead' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Pick when to try them again.');
    fireEvent.click(dialog.getByRole('button', { name: 'In 3 months' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Close lead' }));
    await waitFor(() => expect(posts[0].body).toMatchObject({ kind: 'closed', reason: 'not_now', follow_up_on: addDays(TODAY, 90) }));
  });

  it('says so when the lead is gone', async () => {
    open('/events/corporate?lead=nope');
    expect(await screen.findByText('That lead no longer exists.')).toBeInTheDocument();
  });
});

describe('adding one', () => {
  it('needs only the company, and opens it once saved', async () => {
    open();
    await screen.findByText('Kite Labs');
    fireEvent.click(button('Add lead'));
    const form = within(await screen.findByRole('dialog', { name: 'Add a lead' }));
    fireEvent.click(form.getByRole('button', { name: 'Add lead' }));
    expect(await form.findByText('Enter the company name.')).toBeInTheDocument();
    fireEvent.click(form.getByRole('radio', { name: 'We’re contacting them' }));
    fireEvent.change(form.getByLabelText('Company'), { target: { value: 'Topaz' } });
    fireEvent.click(form.getByRole('button', { name: 'Add lead' }));
    expect(await screen.findByRole('dialog', { name: 'Topaz' })).toBeInTheDocument();
    expect(posts[0]).toMatchObject({ method: 'POST', path: '', body: { company: 'Topaz', direction: 'outbound', channel: 'email', company_type: null, preferred_month: null } });
    expect(posts[0].body.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('points to the lead we already have', async () => {
    open();
    await screen.findByText('Kite Labs');
    fireEvent.click(button('Add lead'));
    const form = within(await screen.findByRole('dialog', { name: 'Add a lead' }));
    fireEvent.change(form.getByLabelText('Company'), { target: { value: ' kite labs' } });
    expect(form.getByRole('status')).toHaveTextContent('Kite Labs is already a lead (new).');
    fireEvent.click(form.getByRole('button', { name: 'Open it' }));
    expect(await screen.findByRole('dialog', { name: 'Kite Labs' })).toBeInTheDocument();
    expect(posts).toEqual([]);
  });

  it('edits without touching the stage', async () => {
    open('/events/corporate?lead=d1');
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Acme' })).getByRole('button', { name: 'Edit details' }));
    const form = within(await screen.findByRole('dialog', { name: 'Edit Acme' }));
    fireEvent.change(form.getByLabelText('Website'), { target: { value: 'acme.com' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(posts[0]).toMatchObject({ method: 'PATCH', path: '/d1', body: { website: 'acme.com' } }));
    expect(posts[0].body).not.toHaveProperty('status');
    expect(posts[0].body).not.toHaveProperty('next_follow_up_on');
  });
});

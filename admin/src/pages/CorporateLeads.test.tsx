import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Toaster, toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CorporateLead, LeadContact } from '@/lib/corporateLead';
import { addDays } from '@/lib/corporateLead';
import { todayIstYmd } from '@/lib/guildPlan';
import CorporateLeads from './CorporateLeads';

const TODAY = todayIstYmd();
let leads: CorporateLead[];
let history: any[];
let posts: Array<{ method: string; path: string; body: any }>;
let failNext: string | null;

const contact = (id: string, fields: Partial<LeadContact> = {}): LeadContact => ({
  id, name: null, role: null, email: null, phone: null, is_main: false, created_at: '2027-01-01T00:00:00Z', ...fields,
});
const INBOX = contact('c-inbox', { email: 'hello@acme.com', role: 'Head of People', is_main: true });
const ASHA = contact('c-asha', { name: 'Asha', phone: '9000000001', created_at: '2027-01-02T00:00:00Z' });

const lead = (id: string, company: string, fields: Partial<CorporateLead> = {}): CorporateLead => ({
  id, company, direction: 'outbound', channel: 'email', source: null, company_type: null, website: null, contacts: [], contact_name: null, contact_role: null,
  email: null, phone: null, team_size: null, preferred_month: null, venue: 'not_sure', budget_band: 'not_sure', message: null, why_now: null,
  mention: null, research_url: null, status: 'new', closed_reason: null, amount_inr: null, event_date: null, next_follow_up_on: null,
  last_contacted_at: null, replied_at: null, unanswered_count: 0, enquired_at: null, created_by: null,
  created_at: '2027-01-01T00:00:00Z', updated_at: '2027-01-01T00:00:00Z', past_client: null, ...fields,
});

beforeEach(() => {
  posts = []; history = []; failNext = null;
  // jsdom has none, and a checkbox inside a form asks for one.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  leads = [
    lead('n1', 'Kite Labs', { direction: 'inbound', channel: 'website', team_size: 45, contacts: [contact('c-priya', { name: 'Priya Rao', phone: '9845031207', email: 'priya@kite.in', is_main: true })], enquired_at: new Date().toISOString() }),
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
    const body = init.body ? JSON.parse(init.body as string) : null;
    posts.push({ method: init.method, path, body });
    if (failNext) { const error = failNext; failNext = null; return reply({ error }, 500); }
    const change = (ids: string[], fields: Partial<CorporateLead>) => {
      leads = leads.map((l) => (ids.includes(l.id) ? { ...l, ...fields, updated_at: new Date().toISOString() } : l));
      return leads.filter((l) => ids.includes(l.id));
    };
    const people = path.match(/^\/([^/]+)\/contacts(?:\/(.+))?$/);
    if (people) {
      const [, id, contactId = body?.id] = people;
      const had = leads.find((l) => l.id === id)!.contacts;
      const rest = had.filter((c) => c.id !== contactId).map((c) => ({ ...c, is_main: c.is_main && !body?.is_main }));
      const contacts = body ? [...rest, contact(contactId, { ...had.find((c) => c.id === contactId), ...body, id: contactId })] : rest;
      return reply({ lead: change([id], { contacts: contacts.sort((a, b) => Number(b.is_main) - Number(a.is_main)) })[0] });
    }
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
    expect(panel.getByRole('link', { name: 'WhatsApp Priya Rao' })).toHaveAttribute('href', expect.stringContaining('wa.me/919845031207?text=Hi%20Priya'));
    expect(panel.getByRole('link', { name: 'Email Priya Rao' })).toHaveAttribute('href', expect.stringMatching(/^mailto:priya@kite\.in/));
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

describe('people at a company', () => {
  const sheet = async (name: string) => within(await screen.findByRole('dialog', { name }));
  const type = (form: ReturnType<typeof within>, label: string, value: string) => fireEvent.change(form.getByLabelText(label), { target: { value } });
  const cards = (panel: ReturnType<typeof within>) => within(panel.getByRole('list', { name: 'Contacts' })).getAllByRole('listitem').map((li) => li.querySelector('p')!.textContent);
  const acme = (contacts: LeadContact[], fields: Partial<CorporateLead> = {}) => {
    leads = [lead('d1', 'Acme', { status: 'contacted', next_follow_up_on: TODAY, unanswered_count: 1, last_contacted_at: '2027-01-05T03:30:00Z', contacts, ...fields })];
    open('/events/corporate?lead=d1');
    return sheet('Acme');
  };

  it('shows everyone, with their own buttons and what was logged with them', async () => {
    history = [{ id: 'h1', action_id: 'a1', kind: 'wrote', channel: 'email', body: null, details: { contact: { id: 'c-inbox', name: 'hello@acme.com' } }, happened_at: '2027-01-05T06:30:00Z', created_by: null, created_at: '' }];
    const panel = await acme([INBOX, ASHA]);
    expect(cards(panel)).toEqual(['hello@acme.comMain', 'Asha']);
    expect(panel.getByText('Look for: Head of People')).toBeInTheDocument();
    expect(await panel.findByText('We wrote to hello@acme.com · Email')).toBeInTheDocument();
    expect(panel.getByText('Wrote 5 Jan', { selector: 'li p' })).toBeInTheDocument();
    expect(panel.getByRole('link', { name: 'WhatsApp Asha' })).toHaveAttribute('href', expect.stringContaining('wa.me/919000000001?text=Hi%20Asha'));
    expect(panel.getByRole('link', { name: 'Email hello@acme.com' })).toBeInTheDocument();
    expect(panel.queryByRole('link', { name: 'Email Asha' })).toBeNull();
  });

  it('says where to look when there is nobody', async () => {
    expect((await acme([])).getByText('No phone or email yet. Try LinkedIn or the form on their website.')).toBeInTheDocument();
  });

  it('adds someone, and suggests a named person over an inbox as the main contact', async () => {
    const panel = await acme([INBOX]);
    expect(cards(panel)).toEqual(['hello@acme.com']); // no Main chip on the only one
    fireEvent.click(panel.getByRole('button', { name: 'Add contact' }));
    const form = await sheet('Add a contact');
    fireEvent.click(form.getByRole('button', { name: 'Add contact' }));
    expect(form.getByText('Enter a name, role, phone or email.')).toBeInTheDocument();
    expect(form.getByRole('checkbox', { name: 'Main contact' })).not.toBeChecked();
    type(form, 'Name', 'Priya Rao');
    expect(form.getByRole('checkbox', { name: 'Main contact' })).toBeChecked();
    fireEvent.click(form.getByRole('button', { name: 'Add contact' }));
    await waitFor(() => expect(cards(panel)).toEqual(['Priya RaoMain', 'hello@acme.com']));
    expect(posts).toMatchObject([{ method: 'POST', path: '/d1/contacts', body: { name: 'Priya Rao', role: '', phone: '', email: '', is_main: true } }]);
    expect(posts[0].body.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('leaves the main contact alone when told to', async () => {
    const panel = await acme([INBOX]);
    fireEvent.click(panel.getByRole('button', { name: 'Add contact' }));
    const form = await sheet('Add a contact');
    type(form, 'Name', 'Priya');
    fireEvent.click(form.getByRole('checkbox', { name: 'Main contact' }));
    type(form, 'Name', 'Priya Rao');
    fireEvent.click(form.getByRole('button', { name: 'Add contact' }));
    await waitFor(() => expect(posts[0].body).toMatchObject({ name: 'Priya Rao', is_main: false }));
  });

  it('edits someone and makes them the main contact', async () => {
    const panel = await acme([INBOX, ASHA]);
    fireEvent.click(panel.getByRole('button', { name: 'Edit Asha' }));
    const form = await sheet('Edit Asha');
    expect(form.getByLabelText('Phone')).toHaveValue('9000000001');
    type(form, 'Role', 'Founder');
    fireEvent.click(form.getByRole('checkbox', { name: 'Main contact' }));
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(cards(panel)).toEqual(['AshaMain', 'hello@acme.com']));
    expect(posts).toMatchObject([{ method: 'PATCH', path: '/d1/contacts/c-asha', body: { name: 'Asha', role: 'Founder', phone: '9000000001', is_main: true } }]);
  });

  it('keeps one main contact at all times', async () => {
    const panel = await acme([INBOX, ASHA]);
    fireEvent.click(panel.getByRole('button', { name: 'Edit hello@acme.com' }));
    const form = await sheet('Edit hello@acme.com');
    expect(form.getByRole('checkbox', { name: 'Main contact' })).toBeDisabled();
    expect(form.getByText('To change this, edit someone else and make them the main contact.')).toBeInTheDocument();
  });

  it('asks before removing someone, and says who takes over', async () => {
    const panel = await acme([INBOX, ASHA]);
    fireEvent.click(panel.getByRole('button', { name: 'Edit hello@acme.com' }));
    fireEvent.click((await sheet('Edit hello@acme.com')).getByRole('button', { name: 'Remove' }));
    const ask = await sheet('Remove hello@acme.com?');
    expect(ask.getByText('Their details are deleted from Acme. What was logged with them stays in the history. Asha becomes the main contact.')).toBeInTheDocument();
    expect(posts).toEqual([]);
    fireEvent.click(ask.getByRole('button', { name: 'Remove contact' }));
    await waitFor(() => expect(cards(panel)).toEqual(['Asha']));
    expect(posts).toMatchObject([{ method: 'DELETE', path: '/d1/contacts/c-inbox' }]);
  });

  it('keeps what was typed when a contact doesn’t save', async () => {
    const panel = await acme([INBOX]);
    failNext = 'This lead already has a contact with that email.';
    fireEvent.click(panel.getByRole('button', { name: 'Add contact' }));
    const form = await sheet('Add a contact');
    type(form, 'Email', 'hello@acme.com');
    fireEvent.click(form.getByRole('button', { name: 'Add contact' }));
    expect(await form.findByText('This lead already has a contact with that email.')).toBeInTheDocument();
    expect(form.getByLabelText('Email')).toHaveValue('hello@acme.com');
  });

  it('asks who a message was to only when there is a choice', async () => {
    const panel = await acme([INBOX, ASHA]);
    fireEvent.click(panel.getByRole('button', { name: 'We wrote to them' }));
    const box = await sheet('We wrote to them');
    expect(box.getByRole('radio', { name: 'hello@acme.com' })).toBeChecked();
    expect(box.getByRole('radio', { name: 'Email' })).toBeChecked();
    expect(box.queryByRole('radio', { name: 'Someone new' })).toBeNull();
    fireEvent.click(box.getByRole('radio', { name: 'Asha' }));
    // Asha has a phone and no email.
    expect(box.getByRole('radio', { name: 'WhatsApp' })).toBeChecked();
    fireEvent.click(box.getByRole('button', { name: 'Log it' }));
    await waitFor(() => expect(posts).toMatchObject([{ path: '/log', body: { kind: 'wrote', channel: 'whatsapp', contact_id: 'c-asha' } }]));
  });

  it('doesn’t ask with one contact, or for a note', async () => {
    const panel = await acme([INBOX]);
    fireEvent.click(panel.getByRole('button', { name: 'We wrote to them' }));
    const box = await sheet('We wrote to them');
    expect(box.queryByRole('radiogroup', { name: 'Who?' })).toBeNull();
    fireEvent.click(box.getByRole('button', { name: 'Log it' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body).not.toHaveProperty('contact_id');
    fireEvent.click(panel.getByRole('button', { name: 'Add a note' }));
    expect((await sheet('Add a note')).queryByRole('radiogroup')).toBeNull();
  });

  it('saves someone new together with their reply, and only once if it has to be tried again', async () => {
    const panel = await acme([INBOX]);
    fireEvent.click(panel.getByRole('button', { name: 'They replied' }));
    const box = await sheet('They replied');
    expect(box.getByRole('radio', { name: 'hello@acme.com' })).toBeChecked();
    fireEvent.click(box.getByRole('radio', { name: 'Someone new' }));
    fireEvent.click(box.getByRole('button', { name: 'Log it' }));
    expect(box.getByRole('alert')).toHaveTextContent('Enter their name, phone or email.');
    type(box, 'Name', 'Priya Rao');
    expect(box.getByRole('checkbox', { name: 'Main contact' })).toBeChecked();
    // The contact saves; the reply doesn't, the first time.
    const real = fetch;
    let refuse = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (refuse && String(url).endsWith('/log')) { refuse = false; return new Response(JSON.stringify({ error: 'The server is down' }), { status: 500 }); }
      return real(url, init);
    }));
    fireEvent.click(box.getByRole('button', { name: 'Log it' }));
    expect(await screen.findByText('The server is down')).toBeInTheDocument();
    expect(box.getByLabelText('Name')).toHaveValue('Priya Rao');
    fireEvent.click(box.getByRole('button', { name: 'Log it' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'They replied' })).toBeNull());
    expect(posts.map((p) => p.path)).toEqual(['/d1/contacts', '/d1/contacts', '/log']);
    expect(posts[1].body).toEqual(posts[0].body);
    expect(posts[2].body).toMatchObject({ kind: 'replied', contact_id: posts[0].body.id });
    expect(cards(panel)).toEqual(['Priya RaoMain', 'hello@acme.com']);
  });

  it('can log a reply without knowing who it was', async () => {
    const panel = await acme([]);
    fireEvent.click(panel.getByRole('button', { name: 'They replied' }));
    const box = await sheet('They replied');
    expect(box.getByRole('radio', { name: 'Not sure' })).toBeChecked();
    fireEvent.click(box.getByRole('button', { name: 'Log it' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].body).not.toHaveProperty('contact_id');
  });

  it('says when the form came from someone new, and what it changed', async () => {
    const form = (id: string, details: object) => ({ id, action_id: id, kind: 'enquiry', channel: 'website', body: null, details: { form: {}, ...details }, happened_at: '2027-01-05T06:30:00Z', created_by: null, created_at: '' });
    history = [
      form('h2', { contact: { id: 'x', name: 'Priya Rao' }, contact_added: true }),
      form('h1', { contact: { id: 'x', name: 'Priya Rao' }, previous_contact: { name: 'P. Rao', email: 'p@gmail.com' } }),
    ];
    const panel = await acme([INBOX]);
    expect(await panel.findByText('Someone new, added to the contacts.')).toBeInTheDocument();
    expect(panel.getByText('We had them as P. Rao, p@gmail.com.')).toBeInTheDocument();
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
    fireEvent.change(form.getByLabelText('Contact’s name'), { target: { value: 'Tara' } });
    fireEvent.click(form.getByRole('button', { name: 'Add lead' }));
    expect(await screen.findByRole('dialog', { name: 'Topaz' })).toBeInTheDocument();
    expect(posts[0].body).toMatchObject({ contact_name: 'Tara', contact_role: '', email: '', phone: '' });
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
    // People are edited one by one on the lead.
    expect(form.queryByLabelText('Contact’s name')).toBeNull();
    expect(form.queryByLabelText('Phone')).toBeNull();
    fireEvent.change(form.getByLabelText('Website'), { target: { value: 'acme.com' } });
    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(posts[0]).toMatchObject({ method: 'PATCH', path: '/d1', body: { website: 'acme.com' } }));
    for (const field of ['contact_name', 'contact_role', 'email', 'phone']) expect(posts[0].body).not.toHaveProperty(field);
    expect(posts[0].body).not.toHaveProperty('status');
    expect(posts[0].body).not.toHaveProperty('next_follow_up_on');
  });
});

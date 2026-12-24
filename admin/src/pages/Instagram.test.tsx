import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()), fetchAdmin: vi.fn(), showApiError: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { hasTypedPrice, timeAgo, type InstagramThread } from '@/lib/instagram';
import InstagramAnswers from './InstagramAnswers';
import InstagramDetails from './InstagramDetails';
import InstagramInbox from './InstagramInbox';
import InstagramSettings from './InstagramSettings';
import InstagramTry from './InstagramTry';

const press = async (el: HTMLElement) => act(async () => {
  // Radix menus open from the keyboard in jsdom, which has no pointer events.
  if (el.getAttribute('aria-haspopup') === 'menu') fireEvent.keyDown(el, { key: 'Enter' });
  else fireEvent.click(el);
});
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

type Route = unknown | ((body: any) => unknown);
let routes: Record<string, Route>;
/** Every request that changes something, as "METHOD path" and its body. */
let sent: Array<[string, any]>;

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const overview = {
  mode: 'draft', connection: { status: 'connected', username: 'boardgamecompany' }, claude_ready: true,
  today: { messages_in: 6, replies_sent: 1, hand_offs: 1, cost_usd: 0.004, budget_usd: 0.5 }, counts: { needs: 1, drafts: 0 },
};
const thread = (over: Partial<InstagramThread> = {}): InstagramThread => ({
  id: 't1', username: 'asha', status: 'needs_human', reason_code: 'refund_or_complaint', reason: 'Wants a refund for Friday.',
  paused_until: null, last_customer_at: hoursAgo(3), last_human_at: null, last_bot_at: null, needs_human_since: hoursAgo(3),
  handled_at: null, handled_by: null, updated_at: 'v1', wrote_again: false, can_reply: true, draft: null,
  messages: [{ id: 'm1', from: 'customer', kind: 'text', text: 'Can I get a refund?', status: 'received', sent_by: null, sent_at: hoursAgo(3) }],
  has_more: false, ...over,
});
const settings = {
  settings: {
    mode: 'off', voice_notes: 'Friendly.', intro_enabled: true, intro_line: 'Hi, I’m the BGC bot.', reply_wait_seconds: 5, human_pause_hours: 24,
    max_replies_per_person_per_day: 20, daily_budget_usd: 0.5, retention_days: 7, alert_emails: [], quality: 'standard', version: 3,
  },
  connection: { status: 'connected', username: 'boardgamecompany', connected_by: 'sid@example.com', last_error: null }, claude_ready: true,
};
const answers = [
  { id: 'a1', title: 'Parking', asks: ['Is there parking?'], action: 'answer', answer: 'Street parking only.', is_enabled: true, version: 1 },
  { id: 'a2', title: 'Refunds', asks: ['I want a refund'], action: 'hand_off', answer: null, is_enabled: true, version: 4 },
];

const show = (page: React.ReactNode, at = '/') => render(<MemoryRouter initialEntries={[at]}>{page}</MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  sent = [];
  routes = {};
  vi.mocked(fetchAdmin).mockImplementation(async (path: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${path.replace('/api/admin/instagram/', '')}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (init?.method) sent.push([key, body]);
    if (!(key in routes)) throw new Error(`Unexpected request: ${key}`);
    const answer = routes[key];
    return (typeof answer === 'function' ? answer(body) : answer) as never;
  });
});

describe('Instagram inbox', () => {
  const inbox = (t: InstagramThread, view = 'needs') => {
    routes['GET overview'] = overview;
    routes['GET threads?view=needs'] = { threads: view === 'needs' ? [t] : [] };
    routes[`GET threads?view=${view}`] = { threads: [t] };
  };

  it('says who is waiting and why, and sends a reply for the chat as it was read', async () => {
    inbox(thread());
    routes['POST threads/t1/reply'] = { thread: thread() };
    show(<InstagramInbox />);
    const card = await screen.findByRole('article', { name: 'Chat with @asha' });
    expect(within(card).getByText('Waiting 3 hours')).toBeInTheDocument();
    expect(within(card).getByText('Refund or complaint')).toBeInTheDocument();
    expect(within(card).getByText('Wants a refund for Friday.')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Open in Instagram' })).toHaveAttribute('href', 'https://ig.me/m/asha');
    expect(within(card).getByRole('button', { name: 'Send' })).toBeDisabled();
    type(within(card).getByLabelText('Your reply'), 'On its way!');
    await press(within(card).getByRole('button', { name: 'Send' }));
    expect(sent).toEqual([['POST threads/t1/reply', { text: 'On its way!', seen: 'v1' }]]);
  });

  it('sends an edited draft as edited', async () => {
    inbox(thread({ status: 'bot', reason: null, draft: { id: 'd1', text: 'We meet Friday.' } }), 'drafts');
    routes['POST messages/d1/send'] = { thread: thread() };
    show(<InstagramInbox />);
    await press(await screen.findByRole('button', { name: /Drafts/ }));
    const box = await screen.findByDisplayValue('We meet Friday.');
    type(box, 'We meet Friday. Come along!');
    await press(screen.getByRole('button', { name: 'Send' }));
    expect(sent).toEqual([['POST messages/d1/send', { text: 'We meet Friday. Come along!' }]]);
  });

  it('keeps what was typed and reloads when the chat moved on', async () => {
    inbox(thread());
    routes['POST threads/t1/reply'] = () => { throw new ApiError(409, 'They’ve written again.', {}); };
    show(<InstagramInbox />);
    type(await screen.findByLabelText('Your reply'), 'Hello');
    const before = vi.mocked(fetchAdmin).mock.calls.length;
    await press(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(vi.mocked(fetchAdmin).mock.calls.length).toBeGreaterThan(before + 1));
    expect(showApiError).toHaveBeenCalled();
    expect(screen.getByLabelText('Your reply')).toHaveValue('Hello');
  });

  it('points to the Instagram app after 24 hours, and can still be marked handled', async () => {
    inbox(thread({ can_reply: false }));
    routes['PATCH threads/t1'] = { thread: thread() };
    show(<InstagramInbox />);
    expect(await screen.findByText('It’s been over 24 hours, so reply from the Instagram app.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();
    await press(screen.getByRole('button', { name: 'Mark handled' }));
    expect(sent).toEqual([['PATCH threads/t1', { action: 'mark_handled', seen: 'v1' }]]);
  });

  it('deletes a chat only after saying what goes', async () => {
    inbox(thread());
    routes['DELETE threads/t1'] = { ok: true };
    show(<InstagramInbox />);
    await press(await screen.findByRole('button', { name: 'More for @asha' }));
    await press(await screen.findByRole('menuitem', { name: 'Delete this chat' }));
    expect(sent).toEqual([]);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('The chat stays in the Instagram app');
    await press(within(dialog).getByRole('button', { name: 'Delete chat' }));
    expect(sent).toEqual([['DELETE threads/t1', undefined]]);
    await waitFor(() => expect(screen.queryByRole('article')).not.toBeInTheDocument());
  });

  it('says when a message may not have gone out', async () => {
    inbox(thread({ messages: [{ id: 'm2', from: 'teammate', kind: 'text', text: 'Hi', status: 'unclear', sent_by: 'sid@example.com', sent_at: hoursAgo(1) }] }));
    show(<InstagramInbox />);
    expect(await screen.findByText(/May not have been sent/)).toBeInTheDocument();
  });
});

describe('Instagram settings', () => {
  it('goes live only after a yes', async () => {
    routes['GET settings'] = settings;
    routes['PATCH settings'] = settings;
    show(<InstagramSettings />);
    await press(await screen.findByRole('radio', { name: /^Live/ }));
    expect(sent).toEqual([]);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('The bot will answer new DMs on its own.');
    await press(within(dialog).getByRole('button', { name: 'Go live' }));
    expect(sent).toEqual([['PATCH settings', { mode: 'live', version: 3 }]]);
  });

  it('switches off without needing the latest version, so a stale page can always stop the bot', async () => {
    routes['GET settings'] = { ...settings, settings: { ...settings.settings, mode: 'live' } };
    routes['PATCH settings'] = settings;
    show(<InstagramSettings />);
    await press(await screen.findByRole('radio', { name: /^Off/ }));
    expect(sent).toEqual([['PATCH settings', { mode: 'off' }]]);
  });

  it('can’t run until Instagram is connected', async () => {
    routes['GET settings'] = { ...settings, connection: { status: 'not_connected', username: null, connected_by: null, last_error: null } };
    show(<InstagramSettings />, '/people/instagram/settings?instagram=wrong_account');
    expect(await screen.findByRole('radio', { name: /^Draft/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /^Live/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Connect Instagram' })).toBeEnabled();
    expect(screen.getByText(/That was a different Instagram account/)).toBeInTheDocument();
  });

  it('keeps a value that isn’t one of the usual choices', async () => {
    routes['GET settings'] = { ...settings, settings: { ...settings.settings, daily_budget_usd: 0.75 } };
    show(<InstagramSettings />);
    expect(await screen.findByRole('button', { name: '$0.75' })).toBeInTheDocument();
  });
});

describe('Instagram answers', () => {
  beforeEach(() => { routes['GET answers'] = { answers }; });

  it('adds an answer with a live link, and warns about a typed price without blocking it', async () => {
    routes['POST answers'] = { answers };
    show(<InstagramAnswers />);
    await press(await screen.findByRole('button', { name: 'Add answer' }));
    type(screen.getByLabelText('Topic'), 'Joining');
    type(screen.getByLabelText('What to say'), 'It is ₹400. Join: ');
    expect(screen.getByText(/The bot already reads live prices/)).toBeInTheDocument();
    await press(screen.getByRole('button', { name: 'Insert' }));
    await press(await screen.findByRole('menuitem', { name: 'WhatsApp group link' }));
    await press(screen.getByRole('button', { name: 'Save' }));
    expect(sent[0][0]).toBe('POST answers');
    expect(sent[0][1]).toMatchObject({ title: 'Joining', action: 'answer', answer: 'It is ₹400. Join: {whatsapp_group}' });
  });

  it('asks for the missing piece before saving', async () => {
    show(<InstagramAnswers />);
    await press(await screen.findByRole('button', { name: 'Add answer' }));
    await press(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Give it a topic, like “Parking”.')).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it('reorders and switches off from the list', async () => {
    routes['PUT answers/order'] = { answers };
    routes['PATCH answers/a2'] = { answers };
    show(<InstagramAnswers />);
    await press(await screen.findByRole('button', { name: 'Move “Refunds” up' }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Use “Refunds”' })).toBeEnabled());
    await press(screen.getByRole('switch', { name: 'Use “Refunds”' }));
    expect(sent).toEqual([
      ['PUT answers/order', { ids: ['a2', 'a1'] }],
      ['PATCH answers/a2', { is_enabled: false, version: 4 }],
    ]);
  });
});

describe('BGC details and Try it', () => {
  it('sends only what changed', async () => {
    const details = {
      whatsapp_group_url: 'https://chat.whatsapp.com/abc', contact_whatsapp: '919812345678', instagram_url: 'https://www.instagram.com/x/',
      discord_url: null, player_count_label: '4k+', about: 'We play.', version: 2,
    };
    routes['GET details'] = { details };
    routes['PATCH details'] = { details: { ...details, player_count_label: '5k+', version: 3 } };
    show(<InstagramDetails />);
    expect(await screen.findByDisplayValue('+91 98123 45678')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    const count = screen.getByLabelText('How many players');
    type(count, '5k+');
    await press(screen.getByRole('button', { name: 'Save' }));
    expect(sent).toEqual([['PATCH details', { player_count_label: '5k+', version: 2 }]]);
  });

  it('shows what the bot would leave to a person', async () => {
    routes['POST try'] = { result: 'hand_off', reason_code: 'refund_or_complaint', reason: 'They want money back.' };
    show(<InstagramTry />);
    type(screen.getByLabelText('Their message'), 'Refund me');
    await press(screen.getByRole('button', { name: 'See what the bot says' }));
    expect(await screen.findByText('The bot would leave this to you: Refund or complaint')).toBeInTheDocument();
    expect(sent).toEqual([['POST try', { message: 'Refund me' }]]);
  });
});

describe('wording helpers', () => {
  it('spots typed prices, percentages and plan names, and nothing else', () => {
    for (const text of ['It’s ₹400', 'Rs. 400', '20% off', 'Get Guildmaster', '400 rupees']) expect(hasTypedPrice(text), text).toBe(true);
    for (const text of ['We have {game_count} games', 'Doors open at 6', 'Bring 4 friends', 'Friday the 25th']) expect(hasTypedPrice(text), text).toBe(false);
  });

  it('rounds times down', () => {
    const now = Date.parse('2026-12-24T12:00:00Z');
    expect(timeAgo('2026-12-24T11:59:40Z', now)).toBe('just now');
    expect(timeAgo('2026-12-24T10:01:00Z', now)).toBe('1 hour ago');
    expect(timeAgo('2026-12-22T11:00:00Z', now)).toBe('2 days ago');
  });
});

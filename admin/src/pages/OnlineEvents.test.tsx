import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const routes: Record<string, unknown> = {};
const calls: Array<{ method: string; path: string; body: any }> = [];
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  showApiError: vi.fn(),
  fetchAdmin: async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path, body: init.body ? JSON.parse(init.body as string) : undefined });
    const key = `${method} ${path.replace('/api/admin/', '')}`;
    if (!(key in routes)) return { tournaments: [], events: [] };
    return structuredClone(routes[key]);
  },
}));

import { NeedsYouSection } from '@/components/fr/NeedsYouSection';
import { OnlineInviteCard } from '@/components/OnlineInviteCard';
import { eventPlace, leaksJoinLink, type EventInvite } from '@/lib/onlineEvent';
import { validateEvent, validateManualRegistration } from '@/lib/validation';
import CalendarSettings from './CalendarSettings';
import EventDrawer from './EventDrawer';

const event = {
  id: 'e1', name: 'Online Clocktower', description: '', date: '2031-01-15T14:30:00Z', end_date: null, is_all_day: false,
  ends_at: '2031-01-15T18:29:59Z', venue_name: 'Discord', venue_area: null, is_online: true, join_url: 'https://discord.gg/abc',
  join_instructions: null, price: 300, capacity: 20, custom_questions: [], price_includes: null, llm_notes: null, is_published: true,
  guild_path_exclusive: false, replay_pass_free: false, is_collaboration: false, externally_managed: false,
  external_registration_url: null, google_photos_url: null, created_at: '2030-12-01T00:00:00Z',
};
const invite: EventInvite = {
  connection: 'connected', join_url: 'https://discord.gg/abc', instructions: null, needs_sync: false, can_save_quietly: true,
  last_synced_at: new Date().toISOString(), last_error: null, people: 3, invited: 3,
  replies: { yes: 2, no: 0, maybe: 1 }, missing_email: [], refused: [],
};
const show = (path: string, element: React.ReactNode, at = path) => render(
  <MemoryRouter initialEntries={[at]}><Routes><Route path={path} element={element} /><Route path="*" element={<p>elsewhere</p>} /></Routes></MemoryRouter>,
);
const saved = (method: string) => calls.find((c) => c.method === method && !c.path.includes('invite'))?.body;

beforeEach(() => {
  for (const k of Object.keys(routes)) delete routes[k];
  calls.length = 0;
  routes['GET events/e1'] = { event };
  routes['GET events/e1/invite'] = invite;
});

describe('event editor', () => {
  it('asks before a link change emails everyone, then saves it', async () => {
    show('/events/:id/edit', <EventDrawer mode="edit" />, '/events/e1/edit');
    fireEvent.change(await screen.findByLabelText('Joining link'), { target: { value: 'https://discord.gg/new' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);
    expect(await screen.findByText('Email 3 people?')).toBeInTheDocument();
    expect(saved('PATCH')).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Save and send' }));
    await waitFor(() => expect(saved('PATCH')).toMatchObject({ is_online: true, join_url: 'https://discord.gg/new', venue_area: null }));
    expect(saved('PATCH')).not.toHaveProperty('notify_guests');
  });

  it('can save a change without emailing anyone', async () => {
    show('/events/:id/edit', <EventDrawer mode="edit" />, '/events/e1/edit');
    fireEvent.change(await screen.findByLabelText('Joining link'), { target: { value: 'https://discord.gg/new' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Save without emailing' }));
    await waitFor(() => expect(saved('PATCH')).toMatchObject({ join_url: 'https://discord.gg/new', notify_guests: false }));
  });

  it('does not offer a quiet save it cannot keep', async () => {
    routes['GET events/e1/invite'] = { ...invite, can_save_quietly: false };
    show('/events/:id/edit', <EventDrawer mode="edit" />, '/events/e1/edit');
    fireEvent.change(await screen.findByLabelText('Joining link'), { target: { value: 'https://discord.gg/new' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);
    expect(await screen.findByRole('button', { name: 'Save and send' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save without emailing' })).toBeNull();
  });

  it('saves a price change without asking, since nobody is emailed', async () => {
    show('/events/:id/edit', <EventDrawer mode="edit" />, '/events/e1/edit');
    fireEvent.change(await screen.findByLabelText('Price'), { target: { value: '400' } });
    fireEvent.blur(screen.getByLabelText('Price'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);
    await waitFor(() => expect(saved('PATCH')).toMatchObject({ price: 400 }));
    expect(calls.some((c) => c.path.includes('invite'))).toBe(false);
  });

  it('names people without an email when an event moves online', async () => {
    routes['GET events/e1'] = { event: { ...event, is_online: false, venue_name: 'Zolives', venue_area: 'Indiranagar', join_url: null, price_includes: '₹200 cover' } };
    routes['GET events/e1/invite'] = { ...invite, missing_email: [{ id: 'r1', name: 'Ravi' }] };
    show('/events/:id/edit', <EventDrawer mode="edit" />, '/events/e1/edit');
    const online = await screen.findByRole('switch', { name: 'Online event' });
    fireEvent.click(online);
    expect(screen.queryByPlaceholderText('e.g. Indiranagar')).toBeNull();
    fireEvent.click(online); // Changed their mind: the venue comes back.
    expect(screen.getByPlaceholderText('e.g. Zolives')).toHaveValue('Zolives');
    fireEvent.click(online);
    fireEvent.click(screen.getByRole('button', { name: 'Discord' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Save changes' })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Email 3 people?' });
    expect(within(dialog).getByText(/No email saved for Ravi/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save and send' }));
    await waitFor(() => expect(saved('PATCH')).toMatchObject({ is_online: true, venue_name: 'Discord', price_includes: '' }));
  });

  it('starts new events in person, and copies an online one without its link', async () => {
    const inPerson = { ...event, id: 'e0', is_online: false, venue_name: 'Zolives', created_at: '2030-11-01T00:00:00Z' };
    routes['GET events'] = { events: [event, inPerson] };
    const first = show('/events/new', <EventDrawer mode="create" />);
    await waitFor(() => expect(screen.getByPlaceholderText('e.g. Zolives')).toHaveValue('Zolives'));
    expect(screen.getByRole('switch', { name: 'Online event' })).not.toBeChecked();
    first.unmount();
    show('/events/new', <EventDrawer mode="create" />, '/events/new?copy=e1');
    expect(await screen.findByLabelText('Where online')).toHaveValue('Discord');
    expect(screen.getByLabelText('Joining link')).toHaveValue('');
  });

  it('warns when the link is typed where the public can read it', async () => {
    routes['GET events/e1'] = { event: { ...event, description: 'Join us at discord.gg/abc' } };
    show('/events/:id/edit', <EventDrawer mode="edit" />, '/events/e1/edit');
    expect(await screen.findByText(/This looks like a joining link/)).toBeInTheDocument();
  });
});

describe('invite card', () => {
  it('shows who is invited and syncs on request', async () => {
    routes['POST events/e1/invite/sync'] = { ...invite, people: 4, invited: 4 };
    show('/', <OnlineInviteCard eventId="e1" isPast={false} />);
    expect(await screen.findByText('3 of 3 people invited')).toBeInTheDocument();
    expect(screen.getByText(/2 said yes · 1 maybe/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Sync now/ }));
    expect(await screen.findByText('4 of 4 people invited')).toBeInTheDocument();
  });

  it('points to whatever is stopping an invite', async () => {
    routes['GET events/e1/invite'] = {
      ...invite, join_url: null, missing_email: [{ id: 'r1', name: 'Ravi' }], refused: [{ email: 'bad@x.zz', registration_id: 'r2' }],
    };
    show('/', <OnlineInviteCard eventId="e1" isPast={false} />);
    expect(await screen.findByText(/No joining link yet/)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Fix email' }).map((a) => a.getAttribute('href'))).toEqual(['/bookings/r1', '/bookings/r2']);
  });

  it('says invites are stuck when Google is disconnected', async () => {
    routes['GET events/e1/invite'] = { ...invite, connection: 'needs_reconnect', invited: 0 };
    show('/', <OnlineInviteCard eventId="e1" isPast={false} />);
    expect(await screen.findByRole('link', { name: 'Connect Google Calendar' })).toHaveAttribute('href', '/events/calendar');
  });
});

describe('calendar settings', () => {
  it('explains a failed sign-in and offers to connect', async () => {
    routes['GET google-calendar'] = { configured: true, status: 'not_connected', account_email: null, connected_by: null, last_error: null, waiting: 2 };
    show('/events/calendar', <CalendarSettings />, '/events/calendar?google=wrong_account');
    expect(await screen.findByRole('button', { name: 'Connect Google Calendar' })).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent('different Google account');
    expect(screen.getByText(/2 online events have changes waiting/)).toBeInTheDocument();
  });

  it('cannot connect before the keys are added', async () => {
    routes['GET google-calendar'] = { configured: false, status: 'not_connected', account_email: null, connected_by: null, last_error: null, waiting: 0 };
    show('/events/calendar', <CalendarSettings />);
    expect(await screen.findByRole('button', { name: 'Connect Google Calendar' })).toBeDisabled();
  });
});

it('puts online problems in Needs you', () => {
  show('/', <NeedsYouSection onlineEvents={{
    calendar_disconnected: true,
    events: [{ event_id: 'e1', event_name: 'Online Clocktower', event_date: event.date, problem: 'no_link', seats: 3, detail: null }],
  }} />);
  expect(screen.getByText('Google Calendar isn’t connected')).toBeInTheDocument();
  expect(screen.getByText('Online Clocktower has no joining link')).toBeInTheDocument();
  expect(screen.getByText('2')).toBeInTheDocument();
});

it('checks online events and their bookings', () => {
  expect(validateEvent({ ...event, capacity: 201 }).capacity).toContain('up to 200 seats');
  expect(validateEvent({ ...event, is_online: false, capacity: 201 }).capacity).toBeUndefined();
  expect(validateEvent({ ...event, join_url: 'discord.gg/abc' }).join_url).toBeUndefined();
  expect(validateEvent({ ...event, join_url: 'http://discord.gg/abc' }).join_url).toBeDefined();
  expect(validateEvent({ ...event, join_url: 'see whatsapp' }).join_url).toBeDefined();
  const booking = { event_id: 'e1', name: 'Asha', phone: '9845011111', email: '', seats: 1 };
  expect(validateManualRegistration(booking).email).toBeUndefined();
  expect(validateManualRegistration({ ...booking, email_required: true }).email).toContain('joining link');
  expect(eventPlace(event)).toBe('Online · Discord');
  expect(leaksJoinLink('Meet us on Discord', 'https://discord.gg/abc')).toBe(false);
  expect(leaksJoinLink('Go to example.org/room9', 'https://example.org/room9')).toBe(true);
});

import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import GuildPlans from './GuildPlans';
import GuildPlanDrawer, { planFormErrors, planFormWarnings } from './GuildPlanDrawer';
import GuildPromoDrawer from './GuildPromoDrawer';

const base = {
  kind: 'member', tag_along_kind: 'allowance', tag_along_percent: 100, replay_discount_max_inr: null,
  seat_discount_cap_inr: 1000, badge: null, extra_benefit: null, created_at: '', created_by: 'migration:030',
  updated_at: '', updated_by: 'migration:030',
};
const plan = (p: Record<string, unknown>) => ({ ...base, label: String(p.name), benefits: [], active_members: 0, sold: false, ...p });

const PLANS = [
  plan({ id: 'i1', tier: 'initiate', version: 1, name: 'Initiate', price_inr: 600, term_months: 3, event_discount_percent: 20,
    tag_along_kind: 'second_seat', tag_along_seats: 0, tag_along_percent: 10, replay_discount_percent: 20, on_sale: true,
    first_on_sale_at: '2026-04-13T18:30:00Z', color: '#4ECDC4', active_members: 2, sold: true,
    label: 'Initiate · ₹600 plan · from Apr 2026 (on sale)' }),
  plan({ id: 'i2', tier: 'initiate', version: 2, name: 'Initiate', price_inr: 999, term_months: 1, event_discount_percent: 100,
    tag_along_seats: 0, replay_discount_percent: 0, on_sale: false, first_on_sale_at: null, color: '#4ECDC4',
    label: 'Initiate · ₹999 plan · draft' }),
  plan({ id: 'a1', tier: 'adventurer', version: 1, name: 'Adventurer', price_inr: 2000, term_months: 3, event_discount_percent: 100,
    tag_along_seats: 1, replay_discount_percent: 100, replay_discount_max_inr: 1000, on_sale: false,
    first_on_sale_at: '2026-04-13T18:30:00Z', color: '#FFD166', active_members: 3, sold: true,
    label: 'Adventurer · ₹2,000 plan · from Apr 2026' }),
  plan({ id: 'a2', tier: 'adventurer', version: 2, name: 'Adventurer', price_inr: 2499, term_months: 3, event_discount_percent: 100,
    tag_along_seats: 1, replay_discount_percent: 25, on_sale: true, first_on_sale_at: '2026-12-20T05:00:00Z', color: '#FFD166',
    badge: 'Recommended', active_members: 4, sold: true, label: 'Adventurer · ₹2,499 plan · from Dec 2026 (on sale)' }),
  plan({ id: 'h', tier: 'initiate', kind: 'community_host', version: 1, name: 'Community host perk', price_inr: 0, term_months: null,
    event_discount_percent: 20, tag_along_kind: 'second_seat', tag_along_seats: 0, tag_along_percent: 10, replay_discount_percent: 20,
    on_sale: false, first_on_sale_at: null, color: '#4ECDC4', active_members: 32, sold: true, label: 'Community host perk' }),
];

const fetchAdmin = vi.fn();
vi.mock('@/lib/api', () => ({
  fetchAdmin: (...args: unknown[]) => fetchAdmin(...args),
  showApiError: vi.fn(),
}));
vi.mock('@/lib/revalidate', () => ({ useRevalidate: () => {} }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

let mockPromos: any[] = [];

beforeEach(() => {
  mockPromos = [];
  fetchAdmin.mockReset();
  fetchAdmin.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === '/api/admin/guild-promos' && (!init || !init.method || init.method === 'GET')) {
      return { promos: mockPromos, active_promo: mockPromos.find((p) => p.status === 'live') ?? null };
    }
    if (!init || !init.method || init.method === 'GET') return { plans: PLANS };
    if (path.startsWith('/api/admin/guild-promos')) return { promo: mockPromos[0] ?? null };
    return { plan: PLANS[0], created_new_version: false };
  });
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/guild/plans" element={<GuildPlans />} />
        <Route path="/guild/plans/sales/new" element={<><GuildPlans /><GuildPromoDrawer mode="create" /></>} />
        <Route path="/guild/plans/sales/:promoId" element={<><GuildPlans /><GuildPromoDrawer mode="edit" /></>} />
        <Route path="/guild/plans/:planId" element={<><GuildPlans /><GuildPlanDrawer /></>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Plans & prices', () => {
  it('shows each family with what is on sale, drafts, and the read-only host perk', async () => {
    renderAt('/guild/plans');
    const initiate = await screen.findByRole('region', { name: 'Initiate' });
    expect(within(initiate).getByText('On sale')).toBeInTheDocument();
    expect(within(initiate).getByText('Draft, not on sale yet')).toBeInTheDocument();
    expect(within(initiate).getByRole('button', { name: 'Put on sale' })).toBeInTheDocument();
    expect(within(initiate).getByRole('button', { name: 'Delete draft' })).toBeInTheDocument();

    const pathfinder = screen.getByRole('region', { name: 'Pathfinder' });
    expect(within(pathfinder).getByText('Not on sale')).toBeInTheDocument();

    const host = screen.getByRole('region', { name: 'Community host perk' });
    expect(within(host).getByText(/32 members/)).toBeInTheDocument();
    expect(within(host).queryByRole('button')).toBeNull();
  });

  it('lists older versions with who is still on them', async () => {
    renderAt('/guild/plans');
    const adventurer = await screen.findByRole('region', { name: 'Adventurer' });
    expect(within(adventurer).getByText(/4 members on this version · 3 members on older versions/)).toBeInTheDocument();
    fireEvent.click(within(adventurer).getByRole('button', { name: /Older versions \(1\)/ }));
    expect(within(adventurer).getByText('Adventurer · ₹2,000 plan · from Apr 2026')).toBeInTheDocument();
  });

  it('says what putting a draft on sale does before doing it', async () => {
    renderAt('/guild/plans');
    const initiate = await screen.findByRole('region', { name: 'Initiate' });
    fireEvent.click(within(initiate).getByRole('button', { name: 'Put on sale' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Initiate · ₹600 plan · from Apr 2026 \(on sale\) comes off sale\. Its 2 members keep it/)).toBeInTheDocument();
    expect(within(dialog).getByText('New buyers pay ₹999 for:')).toBeInTheDocument();
    expect(within(dialog).getByText('Flat 100% off every event (excluding REPLAY)')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Put on sale' }));
    await waitFor(() => expect(fetchAdmin).toHaveBeenCalledWith('/api/admin/guild-plans/i2/on-sale', {
      method: 'POST', body: JSON.stringify({ on_sale: true }),
    }));
  });

  it('warns what taking a plan off sale means', async () => {
    renderAt('/guild/plans');
    const adventurer = await screen.findByRole('region', { name: 'Adventurer' });
    fireEvent.click(within(adventurer).getByRole('button', { name: 'Take off sale' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/can't be bought, including by AI agents/)).toBeInTheDocument();
    expect(within(dialog).getByText(/The 4 members who hold it keep it/)).toBeInTheDocument();
  });
});

describe('editing a plan', () => {
  it('saves a sold version as a new version, after saying who keeps the old terms', async () => {
    renderAt('/guild/plans/a2');
    const price = await screen.findByLabelText('Price');
    fireEvent.change(price, { target: { value: '2999' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Save as new version' }));
    const dialog = await screen.findByRole('dialog', { name: /Save as a new version of Adventurer/ });
    expect(within(dialog).getByText(/4 people hold Adventurer at ₹2,499\. They keep those terms/)).toBeInTheDocument();
    expect(within(dialog).getByText('New buyers would pay ₹2,999 for:')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save and put on sale' }));
    await waitFor(() => expect(fetchAdmin).toHaveBeenCalledWith('/api/admin/guild-plans/a2', {
      method: 'PATCH', body: JSON.stringify({ price_inr: 2999, put_on_sale: true }),
    }));
  });

  it('saves a display-only change in place without asking', async () => {
    renderAt('/guild/plans/a2');
    fireEvent.click(await screen.findByRole('radio', { name: 'Purple' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(fetchAdmin).toHaveBeenCalledWith('/api/admin/guild-plans/a2', {
      method: 'PATCH', body: JSON.stringify({ color: '#C3A6FF', put_on_sale: false }),
    }));
    expect(screen.queryByRole('dialog', { name: /new version/ })).toBeNull();
  });

  it('previews the card as you type', async () => {
    renderAt('/guild/plans/i2');
    fireEvent.click(await screen.findByRole('button', { name: 'One more tag-along' }));
    const preview = screen.getAllByLabelText('Initiate card preview').at(-1)!;
    expect(within(preview).getByText('Flat 100% off for one tag along for 1 event')).toBeInTheDocument();
  });
});

describe('plan form checks', () => {
  const ok = {
    price_inr: 999, term_months: 1, event_discount_percent: 100, tag_along_seats: 0, replay_discount_percent: 0,
    replay_discount_max_inr: null, seat_discount_cap_inr: 1000, badge: '', color: '#4ECDC4', extra_benefit: '',
  };

  it('passes a sensible plan', () => {
    expect(planFormErrors(ok)).toEqual({});
    expect(planFormWarnings(ok)).toEqual([]);
  });

  it('words each problem as a fix', () => {
    expect(planFormErrors({ ...ok, price_inr: null }).price_inr).toMatch(/whole rupees/);
    expect(planFormErrors({ ...ok, term_months: 30 }).term_months).toMatch(/1 and 24 months/);
    expect(planFormErrors({ ...ok, event_discount_percent: 120 }).event_discount_percent).toMatch(/0% to 100%/);
    expect(planFormErrors({ ...ok, badge: 'x'.repeat(21) }).badge).toMatch(/20 characters/);
  });

  it('flags an extra zero and an uncapped free plan without blocking them', () => {
    expect(planFormWarnings({ ...ok, price_inr: 49990 })[0]).toMatch(/extra zero/);
    expect(planFormWarnings({ ...ok, seat_discount_cap_inr: null })[0]).toMatch(/completely free/);
  });
});

describe('site-wide sales on Plans & prices', () => {
  it('shows a live Holiday Sale banner, overlays discounted prices on plan cards, and can pause it', async () => {
    mockPromos = [
      {
        id: 'promo-1',
        name: 'Holiday Sale',
        banner_text: null,
        discount_mode: 'percent',
        discount_percent: 20,
        tier_prices_inr: {},
        membership_starts_at: '2027-01-01',
        starts_at: '2026-12-21T00:00:00+05:30',
        ends_at: '2026-12-31T23:59:59+05:30',
        is_active: true,
        status: 'live',
        banner_preview: '20% off all plans · ends 31 Dec 2026 · validity starts 1 Jan 2027',
        paid_members_count: 3,
        total_members_count: 3,
        total_discount_inr: 1500,
        created_at: '', created_by: 'admin@bgc.in', updated_at: '', updated_by: 'admin@bgc.in',
      },
    ];

    renderAt('/guild/plans');
    const salesRegion = await screen.findByRole('region', { name: 'Site-wide sales' });
    expect(within(salesRegion).getByText('Live now')).toBeInTheDocument();
    expect(within(salesRegion).getByText('Holiday Sale')).toBeInTheDocument();
    expect(within(salesRegion).getByText(/3 paid \(₹1,500 off\)/)).toBeInTheDocument();

    const adventurer = screen.getByRole('region', { name: 'Adventurer' });
    expect(within(adventurer).getByText('₹1,999')).toBeInTheDocument();
    expect(within(adventurer).getByText('₹2,499')).toBeInTheDocument();
    expect(within(adventurer).getByText('20% OFF')).toBeInTheDocument();

    fireEvent.click(within(salesRegion).getByRole('button', { name: 'Pause sale' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pause sale' }));
    await waitFor(() => expect(fetchAdmin).toHaveBeenCalledWith('/api/admin/guild-promos/promo-1', {
      method: 'PATCH',
      body: JSON.stringify({ is_active: false }),
    }));
  });

  it('creates a new custom-price sale with a delayed start date', async () => {
    renderAt('/guild/plans/sales/new');
    fireEvent.change(await screen.findByLabelText('Sale name'), { target: { value: 'Holiday Sale' } });
    fireEvent.click(screen.getByRole('radio', { name: /Custom sale price per plan/ }));
    const advInput = await screen.findByLabelText('Adventurer sale price');
    fireEvent.change(advInput, { target: { value: '1999' } });
    fireEvent.click(screen.getByLabelText('Delay when memberships start'));
    fireEvent.change(await screen.findByLabelText('Memberships start on'), { target: { value: '2027-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save sale' }));

    await waitFor(() => expect(fetchAdmin).toHaveBeenCalledWith('/api/admin/guild-promos', expect.objectContaining({
      method: 'POST',
    })));
    const postCall = fetchAdmin.mock.calls.find(([url, init]) => url === '/api/admin/guild-promos' && init?.method === 'POST');
    const payload = JSON.parse(postCall![1].body);
    expect(payload).toMatchObject({
      name: 'Holiday Sale',
      discount_mode: 'custom_prices',
      tier_prices_inr: { adventurer: 1999 },
      membership_starts_at: '2027-01-01',
      is_active: true,
    });
  });
});

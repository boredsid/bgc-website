import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { fetchAdmin, showApiError } from './api';
import { bangaloreDayKey } from './eventDate';
import { useSummary } from './summary';
import type { Need, NeedCheck, NeedsYouLatePayment } from './types';

/** "Thu, 7 Jan", in Bangalore time. */
export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(d);
}

/** "today", "yesterday", "Monday" within the week, then "12 Dec". */
export function formatDayLabel(iso: string, now = Date.now()): string {
  const days = Math.round((Date.parse(bangaloreDayKey(new Date(now))) - Date.parse(bangaloreDayKey(iso))) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return new Intl.DateTimeFormat('en-IN', {
    ...(days < 7 ? { weekday: 'long' } : { day: 'numeric', month: 'short' }), timeZone: 'Asia/Kolkata',
  }).format(new Date(iso));
}

export const firstNameOf = (name: string | null | undefined, fallback = 'Someone') => name?.trim().split(/\s+/)[0] || fallback;

export const paymentMethodLabel = (method: string | null) => (method === 'upi' ? 'UPI' : method?.toUpperCase() || 'Razorpay');

export const latePayerName = (p: NeedsYouLatePayment): string | undefined =>
  p.registrations?.name || p.guild_path_members?.users?.name || p.manual_payment_links?.customer_name || undefined;

/** "a", "a and b", "a, b and c". */
export function listOf(items: string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "Asha" from "asha.r@example.com"; "you" for your own. */
export function dismissedBy(email: string, mine: string | null | undefined): string {
  if (email === mine) return 'you';
  const name = email.split('@')[0].split(/[^A-Za-z]/)[0] || email;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

const CHECK_NAMES: Record<NeedCheck, { room: 'money' | 'events' | 'people'; name: string }> = {
  late_payments: { room: 'money', name: 'late payments' },
  refunds: { room: 'money', name: 'failed refunds' },
  disputes: { room: 'money', name: 'chargebacks' },
  online_events: { room: 'events', name: 'online events' },
  enquiries: { room: 'events', name: 'new corporate leads' },
  corporate_followups: { room: 'events', name: 'corporate follow-ups' },
  instagram: { room: 'people', name: 'Instagram chats' },
  waitlist: { room: 'people', name: 'waitlists' },
  memberships: { room: 'people', name: 'new memberships' },
  drop_offs: { room: 'people', name: 'drop-offs' },
};

/** "Failed refunds and waitlists", or null when everything in this scope was checked. */
export function uncheckedNames(unchecked: NeedCheck[] | undefined, scope: 'all' | 'people' | 'money'): string | null {
  const names = (Object.keys(CHECK_NAMES) as NeedCheck[])
    .filter((c) => unchecked?.includes(c) && (scope === 'all' || CHECK_NAMES[c].room === scope))
    .map((c) => CHECK_NAMES[c].name);
  if (names.length === 0) return null;
  const text = listOf(names);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const TOAST_ID = 'needs-you-dismissed';
export const closeDismissedToast = () => { toast.dismiss(TOAST_ID); };

/**
 * Dismissing callouts and putting them back, for every admin. The screen changes
 * at once; what we asked for is kept only until a summary loaded after the save
 * can speak for itself.
 */
export function useDismissNeeds() {
  const { summary } = useSummary();
  const [asked, setAsked] = useState<Record<string, { hidden: boolean; saved: boolean }>>({});

  useEffect(() => {
    setAsked((cur) => {
      const waiting = Object.entries(cur).filter(([, a]) => !a.saved);
      return waiting.length === Object.keys(cur).length ? cur : Object.fromEntries(waiting);
    });
  }, [summary]);

  async function ask(needs: Need[], hidden: boolean): Promise<boolean> {
    const mark = (entry: { hidden: boolean; saved: boolean } | null) => setAsked((cur) => {
      const next = { ...cur };
      for (const { key } of needs) {
        if (entry) next[key] = entry;
        else delete next[key];
      }
      return next;
    });
    mark({ hidden, saved: false });
    try {
      await fetchAdmin(`/api/admin/needs-you/${hidden ? 'dismiss' : 'restore'}`, {
        method: 'POST',
        body: JSON.stringify(hidden
          ? { items: needs.map(({ key, seen_at, state }) => ({ key, seen_at, state })) }
          : { keys: needs.map((n) => n.key) }),
      });
      mark({ hidden, saved: true });
      return true;
    } catch (err) {
      mark(null);
      showApiError(err);
      return false;
    }
  }

  const putBack = (needs: Need[]) => ask(needs, false);

  async function dismiss(needs: Need[]) {
    if (!(await ask(needs, true))) return;
    toast('Dismissed for everyone', {
      id: TOAST_ID,
      duration: 8000,
      action: { label: 'Undo', onClick: () => { void putBack(needs); } },
      style: { fontSize: 15 },
      actionButtonStyle: {
        height: 44, padding: '0 16px', borderRadius: 10, border: '1px solid #CDBFA9',
        background: '#FFFFFF', color: '#1A1A1A', fontSize: 15, fontWeight: 600,
      },
    });
  }

  return {
    isHidden: (need: Need | null | undefined) => Boolean(need && (asked[need.key]?.hidden ?? need.dismissed)),
    dismiss,
    putBack,
  };
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Plus, ChevronDown, MoreVertical, Search } from 'lucide-react';
import { PageHeader } from '@/components/fr';
import DataTable, { Column } from '@/components/DataTable';
import MobileCardList, { CardField } from '@/components/MobileCardList';
import { StatusBadge } from '@/components/StatusBadge';
import { EmailStatusIcon, resolveEmailStatus } from '@/components/EmailStatusIcon';
import { PhoneCell } from '@/components/PhoneCell';
import { RelativeDate } from '@/components/RelativeDate';
import { ActionSheet, type ActionItem } from '@/components/ActionSheet';
import { BulkActionBar, type BulkAction } from '@/components/BulkActionBar';
import { BulkConfirmDialog } from '@/components/BulkConfirmDialog';
import { PaymentDetailsDialog } from '@/components/PaymentDetailsDialog';
import { CancelBookingDialog } from '@/components/CancelBookingDialog';
import type { PaymentDetailsValue } from '@/components/PaymentDetailsFields';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { listViews, saveView, deleteView, getView } from '@/lib/savedViews';
import { toast } from 'sonner';
import type { Registration, Event } from '@/lib/types';
import { useWhoAmI } from '@/lib/whoami';

const PAGE_KEY = 'registrations';
const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

export default function RegistrationsList() {
  const [params, setParams] = useSearchParams();
  const eventFilter = params.get('event') || '';
  const statusFilter = params.get('status') || '';
  const [regs, setRegs] = useState<Registration[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionTarget, setActionTarget] = useState<Registration | null>(null);
  const [shareSheetOpen, setShareSheetOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Registration | null>(null);
  const [paymentTargets, setPaymentTargets] = useState<Registration[]>([]);
  const [viewsVersion, setViewsVersion] = useState(0);
  const [searchQuery, setSearchQuery] = useState(params.get('phone') || '');
  const navigate = useNavigate();

  const who = useWhoAmI();
  const isGuest = who?.role === 'guest';
  const guestEvents = who?.events ?? [];

  const loadEvents = useCallback(() => {
    if (who?.role === 'guest') {
      // Guests cannot call /api/admin/events (admin-only). Use the scoped list from whoami.
      // Depend on the stable `who` context object, not the per-render `guestEvents` array,
      // to avoid recreating this callback every render (which would loop the load effect).
      setEvents((who.events ?? []) as unknown as Event[]);
      return;
    }
    fetchAdmin<{ events: Event[] }>('/api/admin/events').then((r) => setEvents(r.events)).catch(showApiError);
  }, [who]);

  useEffect(() => { loadEvents(); }, [loadEvents]);

  // A guest must always have an event selected (the API requires event_id and never returns "all").
  useEffect(() => {
    if (isGuest && !eventFilter && guestEvents.length >= 1) {
      setEventFilter(guestEvents[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGuest, guestEvents.length]);

  const loadRegistrations = useCallback((silent: boolean) => {
    if (!silent) setLoading(true);
    const qs = new URLSearchParams();
    if (eventFilter) qs.set('event_id', eventFilter);
    if (statusFilter) qs.set('status', statusFilter);
    fetchAdmin<{ registrations: Registration[] }>(`/api/admin/registrations?${qs}`)
      .then((r) => setRegs(r.registrations))
      .catch((err) => { if (!silent) showApiError(err); })
      .finally(() => { if (!silent) setLoading(false); });
  }, [eventFilter, statusFilter]);

  const refresh = useCallback(() => loadRegistrations(false), [loadRegistrations]);

  useEffect(() => { refresh(); }, [refresh]);

  const hasSendingEmails = regs.some((r) => resolveEmailStatus(r).state === 'sending');
  useEffect(() => {
    if (!hasSendingEmails) return;
    const timer = window.setInterval(() => loadRegistrations(true), 3000);
    return () => window.clearInterval(timer);
  }, [hasSendingEmails, loadRegistrations]);

  const reloadAll = useCallback(() => { loadEvents(); refresh(); }, [loadEvents, refresh]);
  useRevalidate(reloadAll);

  const eventNameById = useMemo(() => Object.fromEntries(events.map((e) => [e.id, e.name])), [events]);
  const selectedEvent = useMemo(() => events.find((e) => e.id === eventFilter) || null, [events, eventFilter]);

  const customFilters = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [k, v] of params.entries()) {
      if (k.startsWith('cq_') && v) out[k.slice(3)] = v;
    }
    return out;
  }, [params]);

  const filterableQuestions = useMemo(
    () => (selectedEvent?.custom_questions ?? []).filter((q) => q.type !== 'text'),
    [selectedEvent],
  );

  const filteredRegs = useMemo(() => {
    const entries = Object.entries(customFilters);
    const q = searchQuery.trim().toLowerCase();
    const digits = q.replace(/\D/g, '');
    return regs.filter((r) => {
      if (q) {
        const nameMatch = r.name.toLowerCase().includes(q);
        const phoneMatch = digits ? r.phone.includes(digits) : r.phone.toLowerCase().includes(q);
        const emailMatch = (r.email || '').toLowerCase().includes(q);
        if (!nameMatch && !phoneMatch && !emailMatch) return false;
      }
      if (entries.length === 0) return true;
      const ans = r.custom_answers || {};
      return entries.every(([qid, val]) => {
        const a = ans[qid];
        if (val === '__yes') return a === true;
        if (val === '__no') return a === false;
        return typeof a === 'string' && a === val;
      });
    });
  }, [regs, customFilters, searchQuery]);

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next);
  }

  function setEventFilter(value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set('event', value); else next.delete('event');
    for (const key of Array.from(next.keys())) {
      if (key.startsWith('cq_')) next.delete(key);
    }
    setParams(next);
  }

  function setCustomFilter(qid: string, value: string) {
    const next = new URLSearchParams(params);
    const k = `cq_${qid}`;
    if (value) next.set(k, value); else next.delete(k);
    setParams(next);
  }

  async function applyStatus(
    rows: Registration[],
    status: Registration['payment_status'],
    payment?: PaymentDetailsValue,
  ) {
    const results = await Promise.allSettled(
      rows.map((reg) =>
        fetchAdmin(`/api/admin/registrations/${reg.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            payment_status: status,
            ...(payment || {}),
          }),
        }),
      ),
    );
    const failed = results.filter((result) => result.status === 'rejected');
    if (failed.length > 0) {
      showApiError((failed[0] as PromiseRejectedResult).reason);
      return false;
    }
    toast.success(rows.length === 1 ? `Marked ${status}` : `Marked ${rows.length} as ${status}`);
    setSelectedIds([]);
    refresh();
    return true;
  }

  async function changeStatus(reg: Registration, status: Registration['payment_status']) {
    if (status === 'cancelled' && reg.payment_status !== 'cancelled') {
      setCancelTarget(reg);
      return;
    }
    if (status === 'pending' && reg.payment_provider === 'razorpay' && reg.payment_status === 'confirmed' && reg.razorpay_payment_id) {
      toast.error('Verified Razorpay payments cannot be moved back to pending — cancel to credit or refund instead.');
      return;
    }
    if (!isGuest && status === 'confirmed' && reg.payment_status !== 'confirmed' && reg.total_amount > 0) {
      setPaymentTargets([reg]);
      return;
    }
    try {
      await applyStatus([reg], status);
    } catch (e) { showApiError(e); }
  }

  const actionItems = (r: Registration): ActionItem[] => [
    { label: 'Mark confirmed', onClick: () => changeStatus(r, 'confirmed'), disabled: r.payment_status === 'confirmed' },
    { label: 'Mark pending', onClick: () => changeStatus(r, 'pending'), disabled: r.payment_status === 'pending' },
    { label: 'Mark cancelled', onClick: () => changeStatus(r, 'cancelled'), disabled: r.payment_status === 'cancelled', destructive: true },
    { label: 'Edit details', onClick: () => navigate(`/registrations/${r.id}`) },
    { label: 'Copy phone', onClick: () => navigator.clipboard?.writeText(r.phone) },
  ];

  // ---- Bulk operations ----
  const selectedRows = useMemo(() => filteredRegs.filter((r) => selectedIds.includes(r.id)), [filteredRegs, selectedIds]);

  async function bulkSetStatus(status: Registration['payment_status']) {
    if (selectedRows.length === 0) return;
    if (
      !isGuest
      && status === 'confirmed'
      && selectedRows.some((row) => row.payment_status !== 'confirmed' && row.total_amount > 0)
    ) {
      setPaymentTargets(selectedRows.filter((row) => row.payment_status !== 'confirmed'));
      return;
    }
    await applyStatus(selectedRows, status);
  }

  function exportCsvForIds(ids: string[]) {
    if (ids.length === 0) return;
    window.location.href = `${API_BASE}/api/admin/registrations/export?ids=${encodeURIComponent(ids.join(','))}`;
  }

  async function whatsappBroadcastFor(rows: Registration[]) {
    if (rows.length === 0) return;
    const phones = rows.map((r) => r.phone).join(', ');
    const message = 'Hi! This is a reminder from Board Game Company about your upcoming event registration.';
    const payload = `${phones}\n\n${message}`;
    try {
      await navigator.clipboard.writeText(payload);
      toast.success(`Copied ${rows.length} phones + message to clipboard`);
    } catch {
      toast.error('Could not copy to clipboard');
    }
  }

  const bulkExportCsv = () => exportCsvForIds(selectedIds);
  const bulkWhatsappBroadcast = () => whatsappBroadcastFor(selectedRows);

  const bulkActions: BulkAction[] = [
    { label: 'Mark confirmed', onClick: () => bulkSetStatus('confirmed') },
    { label: 'Mark cancelled', onClick: () => setConfirmCancelOpen(true), destructive: true },
    // Export hits an admin-only worker endpoint (403 for guests), so hide it for them.
    ...(isGuest ? [] : [{ label: 'Export CSV', onClick: bulkExportCsv }]),
    { label: 'WhatsApp broadcast', onClick: bulkWhatsappBroadcast },
  ];

  const shareSheetActions: ActionItem[] = [
    // The FAB covers manual registration; hosts get their entry point here so
    // the mobile screen keeps a single primary action.
    ...(isGuest ? [] : [{
      label: 'Add community host',
      onClick: () => navigate('/registrations/host'),
    }]),
    ...(isGuest ? [] : [{
      label: `Export CSV (${filteredRegs.length})`,
      onClick: () => exportCsvForIds(filteredRegs.map((r) => r.id)),
      disabled: filteredRegs.length === 0,
    }]),
    {
      label: `WhatsApp broadcast (${filteredRegs.length})`,
      onClick: () => whatsappBroadcastFor(filteredRegs),
      disabled: filteredRegs.length === 0,
    },
  ];

  // ---- Inline status edit (desktop) ----
  function inlineStatus(r: Registration) {
    const isVerifiedRazorpay = r.payment_provider === 'razorpay' && r.payment_status === 'confirmed' && !!r.razorpay_payment_id;
    return (
      <div onClick={(e) => e.stopPropagation()}>
        <Select
          value={r.payment_status}
          onValueChange={async (v) => {
            const prev = r.payment_status;
            const next = v as Registration['payment_status'];
            if (next === prev) return;
            if (next === 'cancelled' && prev !== 'cancelled') {
              setCancelTarget(r);
              return;
            }
            if (!isGuest && next === 'confirmed' && prev !== 'confirmed' && r.total_amount > 0) {
              setPaymentTargets([r]);
              return;
            }
            setRegs((rows) => rows.map((x) => x.id === r.id ? { ...x, payment_status: next } : x));
            try {
              await fetchAdmin(`/api/admin/registrations/${r.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ payment_status: next }),
              });
            } catch (e) {
              setRegs((rows) => rows.map((x) => x.id === r.id ? { ...x, payment_status: prev } : x));
              showApiError(e);
            }
          }}
        >
          <SelectTrigger className="h-7 w-32 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            {!isVerifiedRazorpay && <SelectItem value="pending">Pending</SelectItem>}
            <SelectItem value="confirmed">Confirmed</SelectItem>
            <SelectItem value="cancelled">Cancelled</SelectItem>
          </SelectContent>
        </Select>
      </div>
    );
  }

  const columns: Column<Registration>[] = [
    {
      key: 'name', header: 'Name',
      render: (r) => (
        <span className="inline-flex items-center gap-1.5">
          {r.name}
          {r.is_community_host && (
            <span className="rounded-full bg-accent/15 text-accent-foreground border border-accent/30 px-1.5 py-0.5 text-[10px] font-medium">
              Host
            </span>
          )}
        </span>
      ),
      sortable: true, sortValue: (r) => r.name.toLowerCase(),
    },
    { key: 'phone', header: 'Phone', render: (r) => <PhoneCell phone={r.phone} /> },
    {
      key: 'event', header: 'Event', render: (r) => eventNameById[r.event_id] || '—',
      sortable: true, sortValue: (r) => eventNameById[r.event_id] ?? '',
    },
    {
      key: 'seats', header: 'Seats', render: (r) => r.seats,
      sortable: true, sortValue: (r) => r.seats,
    },
    {
      key: 'total', header: 'Total',
      render: (r) => (
        <span className="inline-flex items-center gap-1.5">
          <span>₹{r.total_amount}</span>
          {r.payment_provider === 'razorpay' && (
            <span className="rounded-full bg-blue-100 text-blue-800 px-1.5 py-0.5 text-[10px] font-medium">
              RZP
            </span>
          )}
          {(r.refund_status === 'full_refund' || r.refund_status === 'partial_refund' || r.refund_status === 'partial_credit') && (
            <span className="rounded-full bg-purple-100 text-purple-800 px-1.5 py-0.5 text-[10px] font-medium">
              {r.refund_status === 'full_refund'
                ? 'Refunded'
                : r.refund_status === 'partial_credit'
                  ? 'Part credit'
                  : 'Part refund'}
            </span>
          )}
        </span>
      ),
      sortable: true, sortValue: (r) => r.total_amount,
    },
    {
      key: 'status', header: 'Status', render: (r) => inlineStatus(r),
      sortable: true, sortValue: (r) => r.payment_status,
    },
    {
      key: 'email_status', header: 'Email', className: 'w-16 text-center',
      render: (r) => (
        <div className="flex justify-center">
          <EmailStatusIcon
            status={r.email_status}
            email={r.email}
            sentAt={r.email_sent_at}
            error={r.email_error}
            createdAt={r.created_at}
          />
        </div>
      ),
      sortable: true, sortValue: (r) => resolveEmailStatus(r).sortRank,
    },
    {
      key: 'created', header: 'Created', render: (r) => <RelativeDate iso={r.created_at} />,
      sortable: true, sortValue: (r) => r.created_at,
    },
  ];

  const fields: CardField<Registration>[] = [
    {
      key: 'name',
      render: (r) => (r.is_community_host ? `${r.name} · host` : r.name),
      primary: true,
    },
    { key: 'event', render: (r) => eventNameById[r.event_id] || '—' },
    { key: 'phone', render: (r) => <PhoneCell phone={r.phone} /> },
    { key: 'total', render: (r) => `${r.seats} seat${r.seats === 1 ? '' : 's'} · ₹${r.total_amount}` },
  ];

  // Split on ends_at so a multi-day event stays under "upcoming" while it runs.
  const upcoming = events.filter((e) => Date.parse(e.ends_at ?? e.date) >= Date.now()).sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  const past = events.filter((e) => Date.parse(e.ends_at ?? e.date) < Date.now()).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));

  // ---- Saved views ----
  const savedViews = useMemo(() => listViews(PAGE_KEY), [viewsVersion]);

  function applySavedView(name: string) {
    const v = getView(PAGE_KEY, name);
    if (!v) return;
    setParams(new URLSearchParams(v.params));
  }

  function handleSaveView() {
    const name = window.prompt('Name this view')?.trim();
    if (!name) return;
    saveView(PAGE_KEY, name, Object.fromEntries(params.entries()));
    setViewsVersion((n) => n + 1);
    toast.success(`Saved view "${name}"`);
  }

  function handleDeleteView() {
    const name = window.prompt('Delete saved view (enter name)')?.trim();
    if (!name) return;
    deleteView(PAGE_KEY, name);
    setViewsVersion((n) => n + 1);
    toast.success(`Deleted view "${name}"`);
  }

  return (
    <div className="space-y-4">
      <PageHeader
        room={isGuest ? 'Partner view' : 'Events'}
        back={isGuest ? undefined : { to: '/events', label: 'Events' }}
        title="All bookings"
        subtitle="Every booking for every event. Seats count toward capacity; cancelled ones do not."
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              className="md:hidden"
              onClick={() => setShareSheetOpen(true)}
              aria-label="Export or share"
            >
              <MoreVertical className="h-5 w-5" />
            </Button>
            {!isGuest && (
              <Button
                type="button"
                variant="outline"
                className="hidden md:inline-flex"
                onClick={() => exportCsvForIds(filteredRegs.map((r) => r.id))}
                disabled={filteredRegs.length === 0}
              >
                Export CSV
              </Button>
            )}
            {!isGuest && (
              <Button asChild variant="outline" className="hidden lg:inline-flex">
                <Link to="/bookings/host">Add host seat</Link>
              </Button>
            )}
            <Button asChild className="hidden md:inline-flex">
              <Link to="/bookings/new">
                <Plus className="h-4 w-4" />
                Book someone in
              </Link>
            </Button>
          </div>
        }
      />
      <div className="flex gap-2.5 flex-wrap items-center">
        <label className="w-full sm:w-[260px] min-h-[42px] lg:min-h-[40px] flex items-center gap-2 px-3 rounded-[10px] border border-[#CDBFA9] bg-white text-[#5E574C]">
          <Search className="h-4 w-4 shrink-0" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Name or phone"
            aria-label="Name or phone"
            className="flex-1 min-w-0 bg-transparent text-[15px] text-[#1A1A1A] outline-none placeholder:text-[#5E574C]"
          />
        </label>
        {isGuest ? (
          guestEvents.length > 1 ? (
            <Select value={eventFilter} onValueChange={(v) => setEventFilter(v)}>
              <SelectTrigger className="w-72"><SelectValue placeholder="Pick an event" /></SelectTrigger>
              <SelectContent>
                {guestEvents.map((e) => <SelectItem key={e.id} value={e.id}>{e.name}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : null
        ) : (
          <Select value={eventFilter || 'all'} onValueChange={(v) => setEventFilter(v === 'all' ? '' : v)}>
            <SelectTrigger className="w-72"><SelectValue placeholder="All events" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All events</SelectItem>
              {upcoming.map((e) => <SelectItem key={e.id} value={e.id}>{e.name}</SelectItem>)}
              {past.length > 0 && <SelectItem value="__sep" disabled>── past ──</SelectItem>}
              {past.map((e) => <SelectItem key={e.id} value={e.id}>{e.name} (past)</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Select value={statusFilter || 'all'} onValueChange={(v) => setFilter('status', v === 'all' ? '' : v)}>
          <SelectTrigger className="w-48"><SelectValue placeholder="All statuses" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="confirmed">Confirmed</SelectItem>
            <SelectItem value="cancelled">Cancelled</SelectItem>
          </SelectContent>
        </Select>
        {filterableQuestions.map((q) => {
          const value = customFilters[q.id] || 'all';
          return (
            <Select
              key={q.id}
              value={value}
              onValueChange={(v) => setCustomFilter(q.id, v === 'all' ? '' : v)}
            >
              <SelectTrigger className="w-56" title={q.label}>
                <SelectValue placeholder={q.label} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{q.label} — any</SelectItem>
                {q.type === 'checkbox' && (
                  <>
                    <SelectItem value="__yes">Yes</SelectItem>
                    <SelectItem value="__no">No</SelectItem>
                  </>
                )}
                {(q.type === 'select' || q.type === 'radio') && q.options?.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.value}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          );
        })}
        {!isGuest && <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="hidden md:inline-flex">
              Saved views <ChevronDown className="ml-1 h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {savedViews.length === 0 ? (
              <DropdownMenuItem disabled>No saved views</DropdownMenuItem>
            ) : (
              savedViews.map((v) => (
                <DropdownMenuItem key={v.name} onClick={() => applySavedView(v.name)}>
                  {v.name}
                </DropdownMenuItem>
              ))
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={handleSaveView}>Save this view…</DropdownMenuItem>
            <DropdownMenuItem onClick={handleDeleteView}>Delete saved view…</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>
      {loading ? <p>Loading…</p> : (
        <>
          <div className="md:hidden">
            <MobileCardList
              rows={filteredRegs}
              fields={fields}
              rowKey={(r) => r.id}
              onRowClick={(r) => setActionTarget(r)}
              emptyMessage="No registrations match these filters."
              trailing={(r) => (
                <div className="flex items-center gap-1.5">
                  <EmailStatusIcon
                    status={r.email_status}
                    email={r.email}
                    sentAt={r.email_sent_at}
                    error={r.email_error}
                    createdAt={r.created_at}
                  />
                  <StatusBadge status={r.payment_status} />
                </div>
              )}
            />
          </div>
          <div className="hidden md:block">
            <BulkActionBar
              count={selectedIds.length}
              actions={bulkActions}
              onClear={() => setSelectedIds([])}
            />
            <DataTable
              rows={filteredRegs}
              columns={columns}
              rowKey={(r) => r.id}
              onRowClick={(r) => navigate(`/bookings/${r.id}${params.toString() ? '?' + params.toString() : ''}`)}
              emptyMessage="No registrations match."
              selectable
              selectedIds={selectedIds}
              onSelectedIdsChange={setSelectedIds}
            />
          </div>
        </>
      )}

      <Link
        to="/bookings/new"
        className="md:hidden fixed right-4 bottom-24 z-30 h-14 w-14 rounded-full bg-[#1A1A1A] text-[#FFF8F0] shadow-lg flex items-center justify-center"
        aria-label="Book someone in"
      >
        <Plus className="h-6 w-6" />
      </Link>

      <ActionSheet
        open={!!actionTarget}
        title={actionTarget ? `${actionTarget.name} · ${eventNameById[actionTarget.event_id] || ''}` : ''}
        actions={actionTarget ? actionItems(actionTarget) : []}
        onClose={() => setActionTarget(null)}
      />

      <ActionSheet
        open={shareSheetOpen}
        title="Export / share"
        actions={shareSheetActions}
        onClose={() => setShareSheetOpen(false)}
      />

      <BulkConfirmDialog
        open={confirmCancelOpen}
        title="Cancel registrations?"
        count={selectedIds.length}
        sampleNames={selectedRows.slice(0, 3).map((r) => r.name)}
        confirmLabel={`Cancel ${selectedIds.length}`}
        onConfirm={() => {
          setConfirmCancelOpen(false);
          bulkSetStatus('cancelled');
        }}
        onCancel={() => setConfirmCancelOpen(false)}
      />

      <PaymentDetailsDialog
        open={paymentTargets.length > 0}
        title={paymentTargets.length === 1
          ? `Confirm payment for ${paymentTargets[0]?.name || 'registration'}`
          : `Confirm ${paymentTargets.length} payments`}
        description={paymentTargets.length === 1
          ? `₹${paymentTargets[0]?.total_amount || 0} will be added to Finance.`
          : 'The same receiving account, date, and payment method will be used for this batch.'}
        confirmLabel={paymentTargets.length === 1 ? 'Mark confirmed' : `Confirm ${paymentTargets.length}`}
        onConfirm={async (payment) => {
          const ok = await applyStatus(paymentTargets, 'confirmed', payment);
          if (ok) setPaymentTargets([]);
        }}
        onCancel={() => setPaymentTargets([])}
      />

      {cancelTarget && (
        <CancelBookingDialog
          open
          entityType="registration"
          entityId={cancelTarget.id}
          customerName={cancelTarget.name}
          customerEmail={cancelTarget.email}
          itemLabel={eventNameById[cancelTarget.event_id] || 'BGC Event'}
          isPaid={cancelTarget.payment_status === 'confirmed'}
          seats={cancelTarget.seats}
          baseAmountInr={cancelTarget.total_amount}
          creditsAppliedInr={cancelTarget.credits_applied || 0}
          convenienceFeePaise={cancelTarget.convenience_fee_paise}
          paymentProvider={cancelTarget.payment_provider}
          razorpayPaymentId={cancelTarget.razorpay_payment_id}
          alreadyRefundedPaise={cancelTarget.refunded_amount_paise ?? 0}
          creditedAmountInr={cancelTarget.credited_amount_inr ?? 0}
          forfeitedAmountPaise={cancelTarget.forfeited_amount_paise ?? 0}
          defaultRefundAccountId={cancelTarget.payment_account_id}
          defaultRefundMethod={cancelTarget.payment_method}
          allowRazorpayRefund={!isGuest}
          onClose={() => setCancelTarget(null)}
          onCancelled={refresh}
        />
      )}
    </div>
  );
}

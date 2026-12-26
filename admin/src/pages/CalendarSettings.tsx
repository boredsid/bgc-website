import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { PageHeader } from '@/components/fr';
import { Button } from '@/components/ui/button';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { adminName } from '@/lib/instagram';
import { CALENDAR_RESULTS, type CalendarConnection } from '@/lib/onlineEvent';
import { useRevalidate } from '@/lib/revalidate';
import { cn } from '@/lib/utils';

const API = '/api/admin/google-calendar';

export default function CalendarSettings() {
  const [data, setData] = useState<CalendarConnection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [askDisconnect, setAskDisconnect] = useState(false);
  const [params, setParams] = useSearchParams();
  const [result, setResult] = useState(() => CALENDAR_RESULTS[params.get('google') ?? '']);

  // Taken out of the address, so a reload doesn't say it again.
  useEffect(() => {
    if (params.has('google')) setParams({}, { replace: true });
  }, [params, setParams]);

  const load = useCallback(async () => {
    try {
      setData(await fetchAdmin<CalendarConnection>(API));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load the calendar connection. Check your internet and try again.');
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  useRevalidate(load);

  async function connect() {
    setBusy(true);
    try {
      const { url } = await fetchAdmin<{ url: string }>(`${API}/connect`, { method: 'POST' });
      window.location.assign(url);
    } catch (err) {
      showApiError(err);
      setBusy(false);
    }
  }

  async function disconnect() {
    setAskDisconnect(false);
    setBusy(true);
    try {
      await fetchAdmin(`${API}/disconnect`, { method: 'POST' });
      setResult(CALENDAR_RESULTS['']);
      toast.success('Google Calendar is disconnected');
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setBusy(false);
    }
  }

  const connected = data?.status === 'connected';

  return (
    <div className="space-y-6 max-w-[760px]">
      <PageHeader
        back={{ to: '/events', label: 'Events' }}
        title="Calendar invites"
        subtitle="Everyone confirmed for an online event gets a Google Calendar invite with the joining link."
      />

      {result && (
        <p role="status" className={cn('rounded-[12px] px-4 py-3 text-[15px] font-medium', result.ok ? 'bg-[#DCFCE7] text-[#14532D]' : 'bg-[#FEF3C7] text-[#78350F]')}>
          {result.text}
        </p>
      )}
      {error && (
        <div role="alert" className="fr-card p-4 flex flex-wrap items-center justify-between gap-3 text-[#991B1B]">
          {error}
          <Button type="button" size="sm" variant="outline" onClick={load}>Try again</Button>
        </div>
      )}
      {!data && !error && <div className="h-32 fr-card animate-pulse" />}

      {data && (
        <section className="fr-card p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold text-[#1A1A1A]">
                {connected ? `Connected as ${data.account_email}`
                  : data.status === 'needs_reconnect' ? 'Needs reconnecting' : 'Not connected'}
              </h2>
              <p className="text-[14px] text-[#5E574C]">
                {!data.configured
                  ? 'The website isn’t set up for Google yet. Ask whoever looks after it to add the Google keys.'
                  : connected
                    ? `Invites go out by themselves.${data.connected_by ? ` Connected by ${adminName(data.connected_by)}.` : ''}`
                    : data.last_error ?? 'You’ll sign in to Google as hello@boardgamecompany.in, then come back here.'}
              </p>
            </div>
            <div className="flex gap-2">
              <Button type="button" variant={connected ? 'outline' : 'default'} disabled={busy || !data.configured} onClick={connect}>
                {data.status === 'not_connected' ? 'Connect Google Calendar' : 'Reconnect'}
              </Button>
              {connected && (
                <Button type="button" variant="destructive" disabled={busy} onClick={() => setAskDisconnect(true)}>Disconnect</Button>
              )}
            </div>
          </div>
          {data.waiting > 0 && (
            <p className="pt-3 border-t border-[#F0E8DC] text-[14px] text-[#78350F]">
              {data.waiting === 1 ? '1 online event has' : `${data.waiting} online events have`} changes waiting to go out.
              {connected ? ' They’re sent within 10 minutes.' : ' They’re sent as soon as this is connected.'}
            </p>
          )}
        </section>
      )}

      <ConfirmDialog
        open={askDisconnect}
        title="Disconnect Google Calendar?"
        description="People already invited keep their invite, but new bookings, cancellations and link changes won’t reach anyone until you connect again."
        confirmLabel="Disconnect"
        cancelLabel="Keep connected"
        destructive
        onConfirm={disconnect}
        onCancel={() => setAskDisconnect(false)}
      />
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { RelativeDate } from '@/components/RelativeDate';
import { Button } from '@/components/ui/button';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { peopleCount, type EventInvite } from '@/lib/onlineEvent';
import { useRevalidate } from '@/lib/revalidate';

/** The joining link and who has the calendar invite, on an online event's page. */
export function OnlineInviteCard({ eventId, isPast }: { eventId: string; isPast: boolean }) {
  const [invite, setInvite] = useState<EventInvite | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const url = `/api/admin/events/${eventId}/invite`;

  const load = useCallback(async () => {
    try {
      setInvite(await fetchAdmin<EventInvite>(url));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load the calendar invite. Check your connection and try again.');
    }
  }, [url]);
  useEffect(() => { load(); }, [load]);
  useRevalidate(load);

  async function sync() {
    setSyncing(true);
    try {
      const next = await fetchAdmin<EventInvite>(`${url}/sync`, { method: 'POST' });
      setInvite(next);
      if (next.last_error || next.needs_sync) toast.error('Some invites still need attention');
      else toast.success('Invites are up to date');
    } catch (err) {
      showApiError(err);
    } finally {
      setSyncing(false);
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(invite?.join_url ?? '');
      toast.success('Joining link copied');
    } catch {
      toast.error('Could not copy link');
    }
  }

  if (error) {
    return (
      <div role="alert" className="fr-card p-4 flex flex-wrap items-center justify-between gap-3 text-[#991B1B]">
        {error}
        <Button type="button" size="sm" variant="outline" onClick={load}>Try again</Button>
      </div>
    );
  }
  if (!invite) return <div className="h-32 fr-card animate-pulse" />;

  const connected = invite.connection === 'connected';
  const replies = invite.replies && [
    invite.replies.yes && `${invite.replies.yes} said yes`,
    invite.replies.maybe && `${invite.replies.maybe} maybe`,
    invite.replies.no && `${invite.replies.no} said no`,
  ].filter(Boolean).join(' · ');

  return (
    <section aria-label="Joining and invites" className="fr-card p-4 lg:p-5 space-y-3">
      <div className="space-y-1.5">
        <span className="fr-lbl">Joining link</span>
        {invite.join_url ? (
          <div className="flex items-center gap-2">
            <a href={invite.join_url} target="_blank" rel="noreferrer" className="flex-1 min-w-0 truncate text-[15px] font-semibold text-[#1A1A1A] underline">
              {invite.join_url.replace(/^https:\/\//, '')}
            </a>
            <Button type="button" size="sm" variant="outline" onClick={copyLink}><Copy className="h-4 w-4" /> Copy</Button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <p className="text-[15px] text-[#78350F] font-medium">No joining link yet. The invite says it’s coming.</p>
            <Button asChild size="sm" variant="outline" className="shrink-0"><Link to={`/events/${eventId}/edit`}>Add link</Link></Button>
          </div>
        )}
      </div>

      <div className="pt-3 border-t border-[#F0E8DC] space-y-2">
        <span className="fr-lbl">Google Calendar invites</span>
        {!connected ? (
          <div className="space-y-2.5">
            <p className="text-[15px] text-[#78350F] font-medium">
              {invite.people > 0 ? `${peopleCount(invite.people)} can’t get an invite` : 'Invites can’t go out'} until Google Calendar is connected.
            </p>
            <Button asChild variant="decision" size="sm"><Link to="/events/calendar">Connect Google Calendar</Link></Button>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[16px] font-semibold text-[#1A1A1A]">
                  {invite.people === 0 ? 'Nobody is confirmed yet' : `${invite.invited} of ${peopleCount(invite.people)} invited`}
                </div>
                <p className="text-[14px] text-[#5E574C]">
                  {replies ? `${replies} · ` : ''}
                  {isPast ? 'The event is over' : invite.needs_sync ? 'Changes are waiting to go out'
                    : invite.last_synced_at ? <>Checked <RelativeDate iso={invite.last_synced_at} /></> : 'Not checked yet'}
                </p>
              </div>
              {!isPast && (
                <Button type="button" size="sm" variant="outline" className="shrink-0" disabled={syncing} onClick={sync}>
                  <RefreshCw className={syncing ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} /> {syncing ? 'Syncing…' : 'Sync now'}
                </Button>
              )}
            </div>
            {/* Refused addresses are listed one by one below. */}
            {invite.last_error && invite.refused.length === 0 && <p className="text-[14px] text-[#991B1B]">{invite.last_error}</p>}
          </>
        )}

        {[
          ...invite.missing_email.map((b) => ({ key: b.id, id: b.id as string | null, text: `${b.name} has no email, so they can’t be invited.` })),
          ...invite.refused.map((g) => ({ key: g.email, id: g.registration_id, text: `Google didn’t accept ${g.email}.` })),
        ].map((row) => (
          <div key={row.key} className="flex items-center justify-between gap-3 text-[14px] text-[#78350F]">
            <span className="min-w-0 [overflow-wrap:anywhere]">{row.text}</span>
            {row.id && <Link to={`/bookings/${row.id}`} className="shrink-0 py-2 font-semibold text-[#1A1A1A] underline">Fix email</Link>}
          </div>
        ))}
      </div>
    </section>
  );
}

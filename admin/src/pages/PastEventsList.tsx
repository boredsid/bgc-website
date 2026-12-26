import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Image, Search } from 'lucide-react';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { formatEventDateLabel as formatEventDate } from '@/lib/eventDate';
import { DateStub, PageHeader, StatusChip } from '@/components/fr';
import { eventPlace } from '@/lib/onlineEvent';
import type { Event } from '@/lib/types';

export default function PastEventsList() {
  const [events, setEvents] = useState<Event[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  const refresh = useCallback(() => {
    fetchAdmin<{ events: Event[] }>('/api/admin/events')
      .then((r) => setEvents(r.events || []))
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(refresh);

  const past = useMemo(() => {
    const nowMs = Date.now();
    const q = search.trim().toLowerCase();
    return events
      .filter((e) => Date.parse(e.ends_at || e.date) < nowMs)
      .filter(
        (e) =>
          !q ||
          e.name.toLowerCase().includes(q) ||
          (e.venue_name || '').toLowerCase().includes(q) ||
          (e.venue_area || '').toLowerCase().includes(q),
      );
  }, [events, search]);

  return (
    <div className="space-y-5">
      <PageHeader
        room="Events"
        back={{ to: '/events', label: 'Events' }}
        title="Past events"
        subtitle="What happened, who came, and photo albums."
      />

      <label className="max-w-sm min-h-[44px] flex items-center gap-2.5 px-3.5 rounded-[12px] border border-[#E3D8C6] bg-white text-[#5E574C]">
        <Search className="h-4 w-4 shrink-0" />
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search past events"
          aria-label="Search past events"
          className="flex-1 min-w-0 h-10 bg-transparent text-[15px] text-[#1A1A1A] outline-none placeholder:text-[#5E574C]"
        />
      </label>

      {loading ? (
        <div className="h-48 fr-card animate-pulse" />
      ) : past.length === 0 ? (
        <div className="fr-card p-6 text-center text-[#5E574C]">
          No past events{search.trim() ? ' matching that search' : ' yet'}.
        </div>
      ) : (
        <div className="fr-card overflow-hidden">
          {past.map((ev) => (
            <Link key={ev.id} to={`/events/${ev.id}`} className="fr-row fr-row-interactive">
              <DateStub iso={ev.date} size="sm" />
              <div className="flex-1 min-w-0">
                <div className="text-[16px] font-semibold truncate">{ev.name}</div>
                <div className="text-[14px] text-[#5E574C] truncate">
                  {formatEventDate(ev)}
                  {eventPlace(ev) ? ` · ${eventPlace(ev)}` : ''}
                </div>
              </div>
              {ev.google_photos_url && (
                <StatusChip tone="teal" className="hidden sm:inline-flex">
                  <Image className="h-3.5 w-3.5" />
                  Photos
                </StatusChip>
              )}
              <ChevronRight className="h-4 w-4 text-[#5E574C] shrink-0" />
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAdminShell } from '@/components/Layout';
import { AddPersonDrawer } from '@/components/AddPersonDrawer';
import { NeedsYouSection } from '@/components/fr/NeedsYouSection';
import { useSummary } from '@/lib/summary';
import { copyWhatsAppBroadcast } from '@/lib/whatsapp';
import UsersList from './UsersList';

function useIsDesktop() {
  const [desktop, setDesktop] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1024px)').matches
      : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setDesktop(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return desktop;
}

export default function PeopleRoom() {
  const isDesktop = useIsDesktop();
  const { summary, refresh } = useSummary();
  const { openSearch } = useAdminShell();
  const [addOpen, setAddOpen] = useState(false);

  if (isDesktop) {
    return <UsersList />;
  }

  const counts = summary?.counts;
  const endingGuild = summary?.ending_guild_members ?? [];
  const peopleNeedsCount = (summary?.needs_you?.waitlist_groups?.length ?? 0)
    + (summary?.needs_you?.drop_off_groups?.length ?? 0)
    + (summary?.needs_you?.instagram_chats ? 1 : 0);

  async function remindEnding() {
    if (endingGuild.length === 0) return;
    const msg =
      "Hi! Just a friendly reminder from Board Game Company that your Guild membership ends this week. Reply if you'd like us to send a renewal link!";
    await copyWhatsAppBroadcast(
      endingGuild.map((m) => m.user_phone),
      msg,
      `Copied ${endingGuild.length} numbers + renewal reminder`,
    );
  }

  return (
    <div className="space-y-6 pb-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="sg text-[28px] font-bold tracking-tight text-[#1A1A1A]">People</h1>
        <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
          Add person
        </Button>
      </div>

      {/* Tap to search */}
      <button
        type="button"
        onClick={openSearch}
        className="w-full h-11 rounded-xl border border-[#CDBFA9] bg-white px-3.5 flex items-center gap-2.5 text-sm text-[#5E574C] text-left hover:border-[#1A1A1A] transition-colors"
      >
        <Search className="w-4 h-4 shrink-0" />
        <span>Name or phone number</span>
      </button>

      {/* Needs you (People-scoped: waitlist + drop-off groups) */}
      {peopleNeedsCount > 0 && (
        <NeedsYouSection
          summary={summary}
          scope="people"
          onActionDone={refresh}
        />
      )}

      {/* Coming up: memberships ending this week */}
      {endingGuild.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Coming up</h2>
          <div className="fr-card overflow-hidden">
            <div className="fr-row justify-between">
              <div className="min-w-0 flex-1">
                <div className="font-semibold text-[16px] text-[#1A1A1A]">
                  {endingGuild.length} membership{endingGuild.length === 1 ? '' : 's'} ending
                </div>
                <div className="text-sm text-[#5E574C] truncate">
                  {endingGuild
                    .slice(0, 3)
                    .map((m) => (m.user_name || m.user_phone).split(' ')[0])
                    .join(', ')}
                  {endingGuild.length > 3 ? ` +${endingGuild.length - 3}` : ''} · this week
                </div>
              </div>
              <Button variant="outline" size="sm" onClick={remindEnding}>
                Remind
              </Button>
            </div>
          </div>
        </section>
      )}

      {/* In People */}
      <section className="space-y-2.5">
        <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">In People</h2>
        <nav className="fr-card overflow-hidden" aria-label="In People">
          <Link to="/people/everyone" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Everyone</div>
              <div className="text-sm text-[#5E574C]">
                {counts ? `All ${counts.users_total.toLocaleString('en-IN')} who ever booked` : 'All registrants'}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {counts && <span className="sg font-bold text-[#5E574C] tabular-nums">{counts.users_total}</span>}
              <ChevronRight className="w-4 h-4 text-[#5E574C]" />
            </div>
          </Link>

          <Link to="/people/guild" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Guild members</div>
              <div className="text-sm text-[#5E574C]">Paid plans and host perks</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {counts && <span className="sg font-bold text-[#5E574C] tabular-nums">{counts.active_guild_paid}</span>}
              <ChevronRight className="w-4 h-4 text-[#5E574C]" />
            </div>
          </Link>

          <Link to="/people/hosts" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Community hosts</div>
              <div className="text-sm text-[#5E574C]">People who run sessions</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {counts && <span className="sg font-bold text-[#5E574C] tabular-nums">{counts.community_hosts}</span>}
              <ChevronRight className="w-4 h-4 text-[#5E574C]" />
            </div>
          </Link>

          <Link to="/people/waitlist" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Waitlist</div>
              <div className="text-sm text-[#5E574C]">Waiting for a spot on a full event</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {counts && <span className="sg font-bold text-[#5E574C] tabular-nums">{counts.waitlist_count}</span>}
              <ChevronRight className="w-4 h-4 text-[#5E574C]" />
            </div>
          </Link>

          <Link to="/people/drop-offs" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Drop-offs</div>
              <div className="text-sm text-[#5E574C]">Started booking, didn&apos;t finish</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {counts && <span className="sg font-bold text-[#5E574C] tabular-nums">{counts.open_drop_offs}</span>}
              <ChevronRight className="w-4 h-4 text-[#5E574C]" />
            </div>
          </Link>

          <Link to="/people/giveaways" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Giveaways</div>
              <div className="text-sm text-[#5E574C]">
                {counts ? `Free spots: ${counts.unused_giveaways} unused` : 'Free booking spots'}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {counts && <span className="sg font-bold text-[#5E574C] tabular-nums">{counts.unused_giveaways}</span>}
              <ChevronRight className="w-4 h-4 text-[#5E574C]" />
            </div>
          </Link>

          <Link to="/people/instagram" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Instagram</div>
              <div className="text-sm text-[#5E574C]">DMs, and the bot that answers them</div>
            </div>
            <ChevronRight className="w-4 h-4 shrink-0 text-[#5E574C]" />
          </Link>

          <Link to="/money/plans" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Guild plans &amp; prices</div>
              <div className="text-sm text-[#5E574C]">Lives in Money</div>
            </div>
            <ChevronRight className="w-4 h-4 text-[#5E574C] shrink-0" />
          </Link>
        </nav>
      </section>

      <AddPersonDrawer
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={() => refresh()}
      />
    </div>
  );
}

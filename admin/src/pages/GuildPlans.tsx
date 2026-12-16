import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { GuildPlanCard } from '@/components/GuildPlanCard';
import { PageHeader, StatusChip } from '@/components/fr';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { GUILD_TIERS, TIER_NAMES, formatInr, planBenefitLines, type AdminGuildPlan, type GuildTier } from '@/lib/guildPlan';
import { toast } from 'sonner';

type Pending =
  | { kind: 'on-sale'; plan: AdminGuildPlan }
  | { kind: 'off-sale'; plan: AdminGuildPlan }
  | { kind: 'delete'; plan: AdminGuildPlan };

function members(n: number): string {
  return `${n} member${n === 1 ? '' : 's'}`;
}

export default function GuildPlans() {
  const navigate = useNavigate();
  const location = useLocation();
  const [plans, setPlans] = useState<AdminGuildPlan[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [working, setWorking] = useState(false);
  const [openHistory, setOpenHistory] = useState<Record<string, boolean>>({});

  const basePath = location.pathname.startsWith('/guild/plans') ? '/guild/plans' : '/money/plans';

  const refresh = useCallback(() => {
    fetchAdmin<{ plans: AdminGuildPlan[] }>('/api/admin/guild-plans')
      .then((r) => setPlans(r.plans))
      .catch(showApiError);
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(refresh);

  const families = useMemo(() => {
    const memberPlans = (plans ?? []).filter((p) => p.kind === 'member');
    return GUILD_TIERS.map((tier) => {
      const versions = memberPlans.filter((p) => p.tier === tier);
      return {
        tier,
        onSale: versions.find((p) => p.on_sale) ?? null,
        drafts: versions.filter((p) => !p.on_sale && !p.first_on_sale_at),
        older: versions.filter((p) => !p.on_sale && p.first_on_sale_at).sort((a, b) => b.version - a.version),
      };
    });
  }, [plans]);
  const hostPerk = plans?.find((p) => p.kind === 'community_host') ?? null;
  const onSaleCount = families.filter((f) => f.onSale).length;

  async function confirmPending() {
    if (!pending) return;
    setWorking(true);
    try {
      if (pending.kind === 'delete') {
        await fetchAdmin(`/api/admin/guild-plans/${pending.plan.id}`, { method: 'DELETE' });
        toast.success('Draft deleted');
      } else {
        await fetchAdmin(`/api/admin/guild-plans/${pending.plan.id}/on-sale`, {
          method: 'POST',
          body: JSON.stringify({ on_sale: pending.kind === 'on-sale' }),
        });
        toast.success(pending.kind === 'on-sale'
          ? `${pending.plan.name} is on sale — live on the site within a minute`
          : `${pending.plan.name} is off sale`);
      }
      setPending(null);
      refresh();
    } catch (err) {
      showApiError(err);
    } finally {
      setWorking(false);
    }
  }

  if (!plans) return <div className="fr-card p-6 text-sm text-[#5E574C]">Loading plans…</div>;

  return (
    <div className="space-y-6 pb-8">
      <PageHeader
        section="Money"
        backTo="/money"
        backLabel="Money"
        title="Plans & prices"
        subtitle="What each Guild plan costs and includes. Changes never touch memberships already sold."
      />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {families.map(({ tier, onSale, drafts, older }) => (
          <section key={tier} className="fr-card overflow-hidden flex flex-col" aria-label={TIER_NAMES[tier]}>
            <div
              className="h-2 w-full"
              style={{ background: onSale?.color || drafts[0]?.color || older[0]?.color || '#E3D8C6' }}
            />
            <div className="p-5 space-y-4 flex-1">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="sg text-[22px] font-bold text-[#1A1A1A]">{TIER_NAMES[tier]}</h2>
                <StatusChip tone={onSale ? 'confirmed' : 'draft'}>
                  {onSale ? 'On sale' : 'Not on sale'}
                </StatusChip>
              </div>

              {onSale ? (
                <div className="space-y-3">
                  <GuildPlanCard plan={onSale} />
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="text-sm text-[#5E574C]">
                      {members(onSale.active_members)} on this version
                      {older.some((p) => p.active_members > 0) && (
                        <> · {members(older.reduce((n, p) => n + p.active_members, 0))} on older versions</>
                      )}
                    </div>
                    <div className="flex gap-2 flex-wrap">
                      <Button size="sm" onClick={() => navigate(`${basePath}/${onSale.id}`)}>Edit</Button>
                      <Button size="sm" variant="outline" onClick={() => setPending({ kind: 'off-sale', plan: onSale })}>
                        Take off sale
                      </Button>
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-[#5E574C]">
                  Nobody can buy {TIER_NAMES[tier]} right now.
                  {drafts.length === 0 && older.length > 0 && ' Put an older version back on sale below.'}
                </p>
              )}

              {drafts.map((draft) => (
                <div key={draft.id} className="rounded-xl border border-dashed border-[#CDBFA9] bg-[#FBF7F1] p-3.5 space-y-3">
                  <GuildPlanCard plan={draft} compact />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <div className="font-semibold text-[#1A1A1A]">Draft, not on sale yet</div>
                    <div className="flex gap-2 flex-wrap">
                      <Button size="sm" onClick={() => setPending({ kind: 'on-sale', plan: draft })}>Put on sale</Button>
                      <Button size="sm" variant="outline" onClick={() => navigate(`${basePath}/${draft.id}`)}>Edit</Button>
                      {!draft.sold && (
                        <Button size="sm" variant="ghost" onClick={() => setPending({ kind: 'delete', plan: draft })}>Delete draft</Button>
                      )}
                    </div>
                  </div>
                </div>
              ))}

              {older.length > 0 && (
                <div className="pt-2 border-t border-[#EDE4D8]">
                  <button
                    type="button"
                    className="text-sm font-semibold text-[#5E574C] hover:text-[#1A1A1A] inline-flex items-center gap-1"
                    onClick={() => setOpenHistory((h) => ({ ...h, [tier]: !h[tier] }))}
                    aria-expanded={!!openHistory[tier]}
                  >
                    {openHistory[tier] ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    Older versions ({older.length})
                  </button>
                  {openHistory[tier] && (
                    <ul className="mt-2.5 space-y-2 list-none p-0">
                      {older.map((p) => (
                        <li key={p.id} className="rounded-xl bg-[#F5EFE5] p-3 text-sm flex items-start justify-between gap-3 flex-wrap">
                          <div className="min-w-0">
                            <div className="font-semibold text-[#1A1A1A]">{p.label}</div>
                            <div className="text-xs text-[#5E574C]">
                              {members(p.active_members)} still on it · last changed by {p.updated_by}
                            </div>
                          </div>
                          <Button size="sm" variant="outline" onClick={() => setPending({ kind: 'on-sale', plan: p })}>
                            Put back on sale
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </section>
        ))}
      </div>

      {hostPerk && (
        <section className="fr-card p-5 space-y-3" aria-label="Community host perk">
          <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Community host perk</h2>
          <div className="grid gap-4 md:grid-cols-[minmax(0,22rem)_1fr] items-start">
            <GuildPlanCard plan={hostPerk} compact />
            <p className="text-sm text-[#5E574C]">
              Every community host gets this free ({members(hostPerk.active_members)}). It changes for
              all hosts at once, so it can&apos;t be edited here — ask a developer.
            </p>
          </div>
        </section>
      )}

      <Dialog open={!!pending} onOpenChange={(o) => { if (!o && !working) setPending(null); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          {pending && <PendingDialog pending={pending} families={families} onSaleCount={onSaleCount} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)} disabled={working}>Keep as is</Button>
            <Button
              variant={pending?.kind === 'on-sale' ? 'default' : 'destructive'}
              onClick={confirmPending}
              disabled={working}
            >
              {working ? 'Working…' : pending?.kind === 'on-sale' ? 'Put on sale' : pending?.kind === 'delete' ? 'Delete draft' : 'Take off sale'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PendingDialog({
  pending,
  families,
  onSaleCount,
}: {
  pending: Pending;
  families: { tier: GuildTier; onSale: AdminGuildPlan | null }[];
  onSaleCount: number;
}) {
  const { plan } = pending;
  const current = families.find((f) => f.tier === plan.tier)?.onSale ?? null;

  if (pending.kind === 'delete') {
    return (
      <>
        <DialogHeader><DialogTitle className="sg">Delete this {plan.name} draft?</DialogTitle></DialogHeader>
        <p className="text-sm text-[#5E574C]">It has never been on sale, so nobody loses anything.</p>
      </>
    );
  }

  if (pending.kind === 'off-sale') {
    return (
      <>
        <DialogHeader><DialogTitle className="sg">Take {plan.name} off sale?</DialogTitle></DialogHeader>
        <div className="text-sm space-y-2 text-[#5E574C]">
          <p>
            {plan.name} will disappear from the Guild Path page and can&apos;t be bought, including by AI
            agents using BGC&apos;s MCP server. The {members(plan.active_members)} who hold it keep it until it ends.
          </p>
          {onSaleCount === 1 && (
            <p className="font-medium text-[#991B1B]">It&apos;s the last plan on sale — nobody will be able to join the Guild Path.</p>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <DialogHeader><DialogTitle className="sg">Put {plan.label} on sale?</DialogTitle></DialogHeader>
      <div className="text-sm space-y-2 text-[#5E574C]">
        {current && current.id !== plan.id ? (
          <p>
            {current.label} comes off sale. Its {members(current.active_members)} keep it until it ends.
          </p>
        ) : (
          <p>It appears on the Guild Path page within a minute.</p>
        )}
        <p className="text-[#1A1A1A] font-medium">New buyers pay {formatInr(plan.price_inr)} for:</p>
        <ul className="list-disc pl-5 text-[#1A1A1A]">
          {planBenefitLines(plan).map((line, i) => <li key={i}>{line}</li>)}
        </ul>
      </div>
    </>
  );
}

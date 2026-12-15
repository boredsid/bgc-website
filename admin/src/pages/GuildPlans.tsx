import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight, ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { GuildPlanCard } from '@/components/GuildPlanCard';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { GUILD_TIERS, TIER_NAMES, formatInr, planBenefitLines, type AdminGuildPlan, type GuildTier } from '@/lib/guildPlan';
import { toast } from 'sonner';

/**
 * Guild → Plans & prices. Full admins change what each Guild Path plan
 * costs and gives; the Guild Path page, AI agents and REPLAY all read the
 * same rows, so a change here is live within a minute with no deploy.
 *
 * A version someone has bought never changes (the database refuses), so
 * editing one creates the next version; its members keep their terms.
 */

type Pending =
  | { kind: 'on-sale'; plan: AdminGuildPlan }
  | { kind: 'off-sale'; plan: AdminGuildPlan }
  | { kind: 'delete'; plan: AdminGuildPlan };

function members(n: number): string {
  return `${n} member${n === 1 ? '' : 's'}`;
}

export default function GuildPlans() {
  const navigate = useNavigate();
  const [plans, setPlans] = useState<AdminGuildPlan[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [working, setWorking] = useState(false);
  const [openHistory, setOpenHistory] = useState<Record<string, boolean>>({});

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

  if (!plans) return <p className="text-sm text-muted-foreground">Loading plans…</p>;

  return (
    <div className="space-y-6 pb-8">
      <div>
        <Link to="/guild" className="text-sm text-muted-foreground inline-flex items-center gap-1 mb-2">
          <ArrowLeft className="h-4 w-4" /> Guild members
        </Link>
        <h1 className="text-2xl font-semibold">Plans &amp; prices</h1>
        <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
          What each Guild Path plan costs and gives. Changes show on the Guild Path page within a
          minute. People who already bought a plan keep exactly what they bought until it ends.
        </p>
      </div>

      {families.map(({ tier, onSale, drafts, older }) => (
        <section key={tier} className="rounded-lg border p-4 space-y-3" aria-label={TIER_NAMES[tier]}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-lg font-semibold">{TIER_NAMES[tier]}</h2>
            <span className={onSale
              ? 'rounded-full bg-emerald-100 text-emerald-900 px-2 py-0.5 text-xs font-medium'
              : 'rounded-full bg-muted text-muted-foreground px-2 py-0.5 text-xs font-medium'}
            >
              {onSale ? 'On sale' : 'Not on sale'}
            </span>
          </div>

          {onSale ? (
            <div className="grid gap-3 md:grid-cols-[minmax(0,22rem)_1fr] items-start">
              <GuildPlanCard plan={onSale} />
              <div className="space-y-2 text-sm">
                <div className="text-muted-foreground">
                  {members(onSale.active_members)} on this version
                  {older.some((p) => p.active_members > 0) && (
                    <> · {members(older.reduce((n, p) => n + p.active_members, 0))} on older versions</>
                  )}
                </div>
                <div className="flex gap-2 flex-wrap">
                  <Button onClick={() => navigate(`/guild/plans/${onSale.id}`)}>Edit</Button>
                  <Button variant="outline" onClick={() => setPending({ kind: 'off-sale', plan: onSale })}>
                    Take off sale
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Nobody can buy {TIER_NAMES[tier]} right now.
              {drafts.length === 0 && older.length > 0 && ' Put an older version back on sale below.'}
            </p>
          )}

          {drafts.map((draft) => (
            <div key={draft.id} className="rounded-md border border-dashed p-3 grid gap-3 md:grid-cols-[minmax(0,22rem)_1fr] items-start">
              <GuildPlanCard plan={draft} compact />
              <div className="space-y-2 text-sm">
                <div className="font-medium">Draft, not on sale yet</div>
                <div className="flex gap-2 flex-wrap">
                  <Button onClick={() => setPending({ kind: 'on-sale', plan: draft })}>Put on sale</Button>
                  <Button variant="outline" onClick={() => navigate(`/guild/plans/${draft.id}`)}>Edit</Button>
                  {!draft.sold && (
                    <Button variant="ghost" onClick={() => setPending({ kind: 'delete', plan: draft })}>Delete draft</Button>
                  )}
                </div>
              </div>
            </div>
          ))}

          {older.length > 0 && (
            <div>
              <button
                type="button"
                className="text-sm text-muted-foreground inline-flex items-center gap-1"
                onClick={() => setOpenHistory((h) => ({ ...h, [tier]: !h[tier] }))}
                aria-expanded={!!openHistory[tier]}
              >
                {openHistory[tier] ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                Older versions ({older.length})
              </button>
              {openHistory[tier] && (
                <ul className="mt-2 space-y-2 list-none p-0">
                  {older.map((p) => (
                    <li key={p.id} className="rounded-md bg-muted/40 p-3 text-sm flex items-start justify-between gap-3 flex-wrap">
                      <div className="min-w-0">
                        <div className="font-medium">{p.label}</div>
                        <div className="text-muted-foreground">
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
        </section>
      ))}

      {hostPerk && (
        <section className="rounded-lg border p-4 space-y-3" aria-label="Community host perk">
          <h2 className="text-lg font-semibold">Community host perk</h2>
          <div className="grid gap-3 md:grid-cols-[minmax(0,22rem)_1fr] items-start">
            <GuildPlanCard plan={hostPerk} compact />
            <p className="text-sm text-muted-foreground">
              Every community host gets this free ({members(hostPerk.active_members)}). It changes for
              all hosts at once, so it can't be edited here — ask a developer.
            </p>
          </div>
        </section>
      )}

      <Dialog open={!!pending} onOpenChange={(o) => { if (!o && !working) setPending(null); }}>
        <DialogContent>
          {pending && <PendingDialog pending={pending} families={families} onSaleCount={onSaleCount} />}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPending(null)} disabled={working}>Keep as is</Button>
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
        <DialogHeader><DialogTitle>Delete this {plan.name} draft?</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">It has never been on sale, so nobody loses anything.</p>
      </>
    );
  }

  if (pending.kind === 'off-sale') {
    return (
      <>
        <DialogHeader><DialogTitle>Take {plan.name} off sale?</DialogTitle></DialogHeader>
        <div className="text-sm space-y-2">
          <p>
            {plan.name} will disappear from the Guild Path page and can't be bought, including by AI
            agents using BGC's MCP server. The {members(plan.active_members)} who hold it keep it until it ends.
          </p>
          {onSaleCount === 1 && (
            <p className="font-medium text-destructive">It's the last plan on sale — nobody will be able to join the Guild Path.</p>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <DialogHeader><DialogTitle>Put {plan.label} on sale?</DialogTitle></DialogHeader>
      <div className="text-sm space-y-2">
        {current && current.id !== plan.id ? (
          <p>
            {current.label} comes off sale. Its {members(current.active_members)} keep it until it ends.
          </p>
        ) : (
          <p>It appears on the Guild Path page within a minute.</p>
        )}
        <p>New buyers pay {formatInr(plan.price_inr)} for:</p>
        <ul className="list-disc pl-5">
          {planBenefitLines(plan).map((line, i) => <li key={i}>{line}</li>)}
        </ul>
      </div>
    </>
  );
}

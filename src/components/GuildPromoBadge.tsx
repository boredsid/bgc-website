import { useEffect, useState } from 'react';

const WORKER_URL = import.meta.env.PUBLIC_WORKER_URL;

interface PublicPromo {
  name: string;
  banner_text: string;
}

/**
 * Lightweight live badge rendered inside the homepage Guild Path band whenever
 * a site-wide Guild sale is active. Reads the 60s-cached `/api/guild-plans`
 * endpoint so sales appear and vanish automatically with zero rebuilds.
 */
export default function GuildPromoBadge() {
  const [promo, setPromo] = useState<PublicPromo | null>(null);

  useEffect(() => {
    if (!WORKER_URL) return;
    let cancelled = false;
    fetch(`${WORKER_URL}/api/guild-plans`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.promo?.name) {
          setPromo({ name: data.promo.name, banner_text: data.promo.banner_text });
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  if (!promo) return null;

  return (
    <div
      className="mt-5 inline-flex flex-wrap items-center gap-2 rounded-xl px-4 py-2.5 text-sm"
      style={{ background: '#FFD166', color: '#1A1A1A', border: '3px solid #FFF8E7' }}
    >
      <span className="font-heading font-bold uppercase tracking-wider text-xs px-2 py-0.5 rounded bg-[#1A1A1A] text-white">
        {promo.name}
      </span>
      <span className="font-semibold">{promo.banner_text}</span>
    </div>
  );
}

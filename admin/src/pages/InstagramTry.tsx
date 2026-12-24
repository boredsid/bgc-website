import { useState } from 'react';
import { InstagramHeader } from '@/components/InstagramNav';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, fetchAdmin } from '@/lib/api';
import { reasonLabel } from '@/lib/instagram';

type Result =
  | { result: 'reply'; text: string }
  | { result: 'ignore' }
  | { result: 'hand_off'; reason_code: string; reason: string };

const EXAMPLES = ['When’s the next event?', 'How much is it?', 'Can I come alone?', 'I want a refund', 'Do you have Catan?'];

export default function InstagramTry() {
  const [message, setMessage] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function ask() {
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true); setAnswer(null); setError(null); setAsked(text);
    try {
      setAnswer(await fetchAdmin<Result>('/api/admin/instagram/try', { method: 'POST', body: JSON.stringify({ message: text }) }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That didn’t work. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5 max-w-[760px]">
      <InstagramHeader title="Try it" subtitle="Ask as if you were DMing BGC. Nothing is sent, but each try counts towards the daily spending limit." />
      <form className="fr-card p-4 space-y-3" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <label htmlFor="try-message" className="text-[14px] font-semibold text-[#1A1A1A]">Their message</label>
        <Textarea id="try-message" rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Type a DM" className="border-[#CDBFA9]" />
        <div className="flex flex-wrap gap-2" aria-label="Examples" role="group">
          {EXAMPLES.map((q) => (
            <Button key={q} type="button" size="sm" variant="secondary" onClick={() => setMessage(q)}>{q}</Button>
          ))}
        </div>
        <Button type="submit" disabled={busy || !message.trim()}>{busy ? 'Thinking…' : 'See what the bot says'}</Button>
      </form>

      {asked && (
        <section aria-live="polite" className="fr-card p-4 flex flex-col gap-3">
          <p className="self-start max-w-[85%] rounded-[14px] rounded-bl-[4px] bg-[#F5EFE5] px-3 py-2 text-[15px] whitespace-pre-wrap [overflow-wrap:anywhere]">{asked}</p>
          {busy && <p className="self-end text-[15px] text-[#5E574C]">The bot is thinking…</p>}
          {error && <p role="alert" className="text-[15px] text-[#991B1B]">{error}</p>}
          {answer?.result === 'reply' && (
            <p className="self-end max-w-[85%] rounded-[14px] rounded-br-[4px] bg-[#E3EFEC] px-3 py-2 text-[15px] whitespace-pre-wrap [overflow-wrap:anywhere]">{answer.text}</p>
          )}
          {answer?.result === 'ignore' && <p className="text-[15px] text-[#3B362F]">The bot wouldn’t reply. It saw nothing here that needs an answer.</p>}
          {answer?.result === 'hand_off' && (
            <div className="rounded-[10px] bg-[#FEF3C7] text-[#78350F] px-3 py-2 text-[15px]">
              <p className="font-semibold">The bot would leave this to you: {reasonLabel(answer.reason_code)}</p>
              {answer.reason && <p>{answer.reason}</p>}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

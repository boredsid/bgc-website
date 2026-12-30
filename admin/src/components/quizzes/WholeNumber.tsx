import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';

/** Only passes on numbers that make sense, so "2" on the way to "25" never gets saved. */
export function WholeNumber({ value, min, max, onChange, id, label }: { id?: string; label?: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  const read = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s) : NaN);
  const parsed = read(text);
  const ok = parsed >= min && parsed <= max;
  return (
    <Input id={id} aria-label={label} inputMode="numeric" className="h-11 tabular-nums" value={text} aria-invalid={!ok}
      onChange={(e) => { setText(e.target.value); const n = read(e.target.value); if (n >= min && n <= max && n !== value) onChange(n); }}
      onBlur={() => { if (!ok) { setText(String(value)); toast.error(`Pick a whole number from ${min} to ${max}.`); } }} />
  );
}

import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { Field } from './Field';

export interface ContactValues {
  name: string;
  role: string;
  phone: string;
  email: string;
  is_main: boolean;
}

export const EMPTY_CONTACT = { name: '', role: '', phone: '', email: '' };

export const hasContact = (c: Omit<ContactValues, 'is_main'>) => [c.name, c.role, c.phone, c.email].some((v) => v.trim() !== '');

interface Props {
  value: ContactValues;
  onChange: (change: Partial<ContactValues>) => void;
  /** Why the tick can't be changed, e.g. they're the only one. */
  mainFixed?: string;
}

/** One person at a company. */
export function ContactFields({ value, onChange, mainFixed }: Props) {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="contact-name" label="Name">
          <Input id="contact-name" value={value.name} maxLength={200} autoComplete="off" onChange={(e) => onChange({ name: e.target.value })} />
        </Field>
        <Field id="contact-role" label="Role">
          <Input id="contact-role" value={value.role} maxLength={120} autoComplete="off" onChange={(e) => onChange({ role: e.target.value })} placeholder="e.g. People lead" />
        </Field>
        <Field id="contact-phone" label="Phone">
          <Input id="contact-phone" type="tel" inputMode="tel" value={value.phone} autoComplete="off" onChange={(e) => onChange({ phone: e.target.value })} />
        </Field>
        <Field id="contact-email" label="Email">
          <Input id="contact-email" type="email" inputMode="email" value={value.email} autoComplete="off" onChange={(e) => onChange({ email: e.target.value })} />
        </Field>
      </div>
      <label className={cn('flex items-start gap-3 py-2', mainFixed ? '' : 'cursor-pointer')}>
        <Checkbox checked={value.is_main} disabled={Boolean(mainFixed)} onCheckedChange={(v) => onChange({ is_main: v === true })} aria-label="Main contact" className="size-5 mt-0.5" />
        <span>
          <span className="block text-[15px] font-semibold text-[#1A1A1A]">Main contact</span>
          <span className="block text-[14px] text-[#5E574C]">{mainFixed ?? 'Who we write to first at this company.'}</span>
        </span>
      </label>
    </div>
  );
}

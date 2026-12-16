import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Link2,
  MessageCircle,
  Plus,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { NumberInput } from '@/components/NumberInput';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatPaise, isValidDecimalRupee } from '@/lib/currency';
import { toast } from 'sonner';
import type { CorporateEvent, Event, FinanceCategory, ManualPaymentLink } from '@/lib/types';

const EXPIRY_OPTIONS: Array<{ label: string; days: number | null }> = [
  { label: '24 hours', days: 1 },
  { label: '3 days', days: 3 },
  { label: '7 days', days: 7 },
  { label: '30 days', days: 30 },
  { label: 'No expiry', days: null },
];

export function buildWhatsAppShareUrl(link: Pick<ManualPaymentLink, 'title' | 'amount_paise' | 'customer_name' | 'customer_phone' | 'razorpay_payment_link_url'>): string {
  const greeting = link.customer_name?.trim() ? `Hi ${link.customer_name.trim()}, ` : 'Hi! ';
  const amount = formatPaise(link.amount_paise);
  const message = `${greeting}here's your Razorpay payment link for ${link.title} (${amount}) with Board Game Company: ${link.razorpay_payment_link_url || ''}`;
  const digits = (link.customer_phone || '').replace(/\D/g, '');
  const phonePath = digits.length === 10 ? `91${digits}` : digits.length >= 11 ? digits : '';
  return `https://wa.me/${phonePath}?text=${encodeURIComponent(message)}`;
}

export function ManualPaymentLinkDialog({
  open,
  categories,
  events,
  corporateEvents,
  onClose,
  onCreated,
}: {
  open: boolean;
  categories: FinanceCategory[];
  events: Event[];
  corporateEvents: CorporateEvent[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const incomeCategories = useMemo(
    () => categories.filter((c) => c.is_active && c.transaction_type === 'income'),
    [categories],
  );

  const defaultCategoryId = useMemo(() => {
    const other = incomeCategories.find((c) => c.name.toLowerCase() === 'other income');
    return other?.id || incomeCategories[0]?.id || '';
  }, [incomeCategories]);

  const corporateCategoryId = useMemo(
    () => incomeCategories.find((c) => c.name.toLowerCase().includes('corporate'))?.id || '',
    [incomeCategories],
  );

  const [amount, setAmount] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [expiresInDays, setExpiresInDays] = useState<number | null>(7);
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [lookingUpPhone, setLookingUpPhone] = useState(false);
  const [notifySms, setNotifySms] = useState(false);
  const [notifyEmail, setNotifyEmail] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [eventId, setEventId] = useState('');
  const [corporateEventId, setCorporateEventId] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<ManualPaymentLink | null>(null);
  const [copied, setCopied] = useState(false);

  function resetForm() {
    setAmount(null);
    setTitle('');
    setCategoryId(defaultCategoryId);
    setCategoryTouched(false);
    setExpiresInDays(7);
    setCustomerPhone('');
    setCustomerName('');
    setCustomerEmail('');
    setNotifySms(false);
    setNotifyEmail(false);
    setShowMore(false);
    setEventId('');
    setCorporateEventId('');
    setNotes('');
    setCreated(null);
    setCopied(false);
  }

  useEffect(() => {
    if (open) {
      resetForm();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultCategoryId]);

  // Autofill name & email when admin types a 10-digit Indian phone already in BGC.
  useEffect(() => {
    if (!open || created) return;
    const digits = customerPhone.replace(/\D/g, '');
    const normalized = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
    if (normalized.length !== 10) return;

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLookingUpPhone(true);
      try {
        const res = await fetchAdmin<{ found: boolean; name?: string | null; email?: string | null }>(
          '/api/admin/lookup-phone',
          { method: 'POST', body: JSON.stringify({ phone: normalized }) },
        );
        if (!cancelled && res.found) {
          if (res.name && !customerName.trim()) setCustomerName(res.name);
          if (res.email && !customerEmail.trim()) setCustomerEmail(res.email);
        }
      } catch {
        // Optional convenience lookup; fail silently.
      } finally {
        if (!cancelled) setLookingUpPhone(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // Intentionally only trigger on phone changes so typing name/email doesn't re-lookup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerPhone, open, created]);

  const phoneDigits = customerPhone.replace(/\D/g, '');
  const phoneValid =
    phoneDigits.length === 0
    || phoneDigits.length === 10
    || (phoneDigits.length === 12 && phoneDigits.startsWith('91'));
  const emailValid = !customerEmail.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim());
  const amountValid = isValidDecimalRupee(amount) && (amount ?? 0) >= 1 && (amount ?? 0) <= 1_000_000;
  const titleValid = title.trim().length >= 2;
  const canSubmit = amountValid && titleValid && Boolean(categoryId) && phoneValid && emailValid && !saving;

  async function handleCreate() {
    if (!canSubmit || amount === null) return;
    setSaving(true);
    try {
      const res = await fetchAdmin<{ payment_link: ManualPaymentLink }>(
        '/api/admin/finance/payment-links',
        {
          method: 'POST',
          body: JSON.stringify({
            title: title.trim(),
            amount,
            category_id: categoryId,
            expires_in_days: expiresInDays,
            ...(customerName.trim() ? { customer_name: customerName.trim() } : {}),
            ...(customerPhone.trim() ? { customer_phone: customerPhone.trim() } : {}),
            ...(customerEmail.trim() ? { customer_email: customerEmail.trim() } : {}),
            notify_sms: notifySms && phoneDigits.length >= 10,
            notify_email: notifyEmail && Boolean(customerEmail.trim()),
            ...(eventId ? { event_id: eventId } : {}),
            ...(corporateEventId ? { corporate_event_id: corporateEventId } : {}),
            ...(notes.trim() ? { notes: notes.trim() } : {}),
          }),
        },
      );
      setCreated(res.payment_link);
      toast.success('Razorpay payment link created');
      onCreated();
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success('Payment link copied');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy link');
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-emerald-700">
                <Check className="h-5 w-5" />
                Payment link ready
              </DialogTitle>
              <DialogDescription>
                Share this link with anyone. Once paid, it automatically logs under <strong>{created.category?.name || 'Finance'}</strong> in the Razorpay account.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 py-1">
              <div className="fr-card-teal p-4 space-y-1">
                <div className="sg text-[22px] font-bold text-[#1A1A1A] tabular-nums">{formatPaise(created.amount_paise)}</div>
                <div className="text-[15px] font-semibold text-[#1A1A1A]">{created.title}</div>
                {(created.customer_name || created.customer_phone) && (
                  <div className="text-[13px] text-[#1F5048]">
                    {[created.customer_name, created.customer_phone].filter(Boolean).join(' · ')}
                  </div>
                )}
              </div>

              {created.razorpay_payment_link_url && (
                <div className="space-y-2">
                  <Label>Razorpay link</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      readOnly
                      value={created.razorpay_payment_link_url}
                      className="font-mono text-xs"
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => copyLink(created.razorpay_payment_link_url!)}
                    >
                      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                    </Button>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <Button
                      type="button"
                      onClick={() => copyLink(created.razorpay_payment_link_url!)}
                    >
                      <Copy className="h-4 w-4 mr-1.5" />
                      {copied ? 'Copied!' : 'Copy link'}
                    </Button>
                    <Button type="button" variant="outline" asChild>
                      <a
                        href={buildWhatsAppShareUrl(created)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <MessageCircle className="h-4 w-4 mr-1.5 text-emerald-600" />
                        Share on WhatsApp
                      </a>
                    </Button>
                  </div>

                  <div className="text-center pt-1">
                    <a
                      href={created.razorpay_payment_link_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground underline"
                    >
                      Preview payment page <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              )}
            </div>

            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" onClick={resetForm}>
                <Plus className="h-4 w-4 mr-1" /> Create another
              </Button>
              <Button type="button" onClick={onClose}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Link2 className="h-4 w-4" />
                Create Razorpay payment link
              </DialogTitle>
              <DialogDescription>
                Collect a payment from anyone via UPI, card, or netbanking. Income posts automatically to Finance when paid.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="mpl-amount">Amount (₹) *</Label>
                  <NumberInput
                    id="mpl-amount"
                    value={amount}
                    onChange={setAmount}
                    step="0.01"
                    min={1}
                    placeholder="e.g. 5000"
                    autoFocus
                    className="h-11"
                  />
                  {amount !== null && !amountValid && (
                    <p className="text-[13px] text-[#991B1B]">Enter ₹1 to ₹10,00,000 (up to 2 decimals).</p>
                  )}
                </div>

                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="mpl-category">Category *</Label>
                  <Select
                    value={categoryId}
                    onValueChange={(val) => {
                      setCategoryId(val);
                      setCategoryTouched(true);
                    }}
                  >
                    <SelectTrigger id="mpl-category" className="h-11"><SelectValue placeholder="Choose category" /></SelectTrigger>
                    <SelectContent>
                      {incomeCategories.map((c) => (
                        <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="mpl-title">What is this payment for? *</Label>
                <Input
                  id="mpl-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={200}
                  placeholder="e.g. Corporate Game Night — Acme Corp, or Catan purchase"
                  className="h-11"
                />
                <p className="text-[13px] text-[#5E574C]">
                  Shown to the payer on Razorpay and used as the ledger title.
                </p>
              </div>

              <div className="space-y-1.5">
                <Label>Link expiry</Label>
                <div className="flex flex-wrap gap-2">
                  {EXPIRY_OPTIONS.map((opt) => {
                    const active = expiresInDays === opt.days;
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => setExpiresInDays(opt.days)}
                        className={`min-h-[36px] px-3.5 rounded-full border text-[13px] font-semibold transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#1A1A1A] text-[#FFF8F0] border-[#1A1A1A]'
                            : 'bg-white text-[#1A1A1A] border-[#CDBFA9] hover:bg-[#FBF7F1]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="fr-card p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="fr-lbl">
                    Payer details (optional)
                  </div>
                  {lookingUpPhone && <span className="text-[12px] text-[#5E574C]">Looking up…</span>}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="mpl-phone" className="text-[13px]">Phone</Label>
                    <Input
                      id="mpl-phone"
                      type="tel"
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="10-digit mobile"
                    />
                    {!phoneValid && (
                      <p className="text-[12px] text-[#991B1B]">Enter a 10-digit mobile number.</p>
                    )}
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="mpl-name" className="text-[13px]">Name</Label>
                    <Input
                      id="mpl-name"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Person or company contact"
                    />
                  </div>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="mpl-email" className="text-[13px]">Email (also sends BGC payment receipt)</Label>
                  <Input
                    id="mpl-email"
                    type="email"
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    placeholder="Optional"
                  />
                  {!emailValid && (
                    <p className="text-[12px] text-[#991B1B]">Enter a valid email address.</p>
                  )}
                </div>

                {(phoneDigits.length >= 10 || customerEmail.trim()) && (
                  <div className="flex flex-wrap gap-4 pt-1 text-[13px]">
                    {phoneDigits.length >= 10 && (
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={notifySms}
                          onChange={(e) => setNotifySms(e.target.checked)}
                          className="accent-[#1A1A1A]"
                        />
                        <span>Send SMS via Razorpay</span>
                      </label>
                    )}
                    {customerEmail.trim() && emailValid && (
                      <label className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={notifyEmail}
                          onChange={(e) => setNotifyEmail(e.target.checked)}
                          className="accent-[#1A1A1A]"
                        />
                        <span>Send Email via Razorpay</span>
                      </label>
                    )}
                  </div>
                )}
              </div>

              <div>
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#5E574C] hover:text-[#1A1A1A] cursor-pointer"
                  onClick={() => setShowMore((v) => !v)}
                >
                  {showMore ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  Link to event / corporate showcase or add notes
                </button>
                {showMore && (
                  <div className="mt-2.5 fr-card p-4 space-y-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="min-w-0 space-y-1.5">
                        <Label className="text-[13px]">Community event (optional)</Label>
                        <Select
                          value={eventId || 'none'}
                          onValueChange={(v) => setEventId(v === 'none' ? '' : v)}
                        >
                          <SelectTrigger><SelectValue placeholder="None" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">None</SelectItem>
                            {events.slice(0, 40).map((ev) => (
                              <SelectItem key={ev.id} value={ev.id}>{ev.name}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="min-w-0 space-y-1.5">
                        <Label className="text-[13px]">Corporate showcase (optional)</Label>
                        <Select
                          value={corporateEventId || 'none'}
                          onValueChange={(v) => {
                            const nextId = v === 'none' ? '' : v;
                            setCorporateEventId(nextId);
                            if (nextId && !categoryTouched && corporateCategoryId) {
                              setCategoryId(corporateCategoryId);
                            }
                          }}
                        >
                          <SelectTrigger><SelectValue placeholder="None" /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">None</SelectItem>
                            {corporateEvents.slice(0, 40).map((ce) => (
                              <SelectItem key={ce.id} value={ce.id}>
                                {ce.company_name}{ce.title ? ` — ${ce.title}` : ''}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div className="min-w-0 space-y-1.5">
                      <Label htmlFor="mpl-notes" className="text-[13px]">Internal notes (not shown to payer)</Label>
                      <Textarea
                        id="mpl-notes"
                        rows={2}
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                        placeholder="Invoice number, deposit terms…"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
              <Button type="button" onClick={handleCreate} disabled={!canSubmit}>
                <Link2 className="h-4 w-4 mr-1.5" />
                {saving ? 'Creating…' : 'Create payment link'}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

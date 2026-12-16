import { useState, type ReactNode } from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { AlertCircle, X } from 'lucide-react';
import { DiscardGuardModal } from './DiscardGuardModal';
import { cn } from '@/lib/utils';

interface Props {
  open: boolean;
  title: string;
  subtitle?: string;
  children: ReactNode;
  dirty: boolean;
  saving: boolean;
  onCancel: () => void;
  onSave: () => void;
  errorCount?: number;
  errorMessage?: string | null;
  /** Wording for the save button when there's nothing wrong, e.g. "Save as version 2". */
  saveLabel?: string;
  /** Optional sticky strip right below the header (e.g. section jump bar). */
  headerExtra?: ReactNode;
  /** Optional secondary actions rendered on the left of the footer (e.g. Delete draft). */
  extraFooter?: ReactNode;
  /** Optional secondary save button (replaces footer Cancel; header close still cancels). */
  secondaryAction?: { label: string; onClick: () => void; disabled?: boolean };
  /** Optional width preset on desktop: 'md' (520px default) or 'lg' (600px, e.g. Event editor). */
  size?: 'md' | 'lg';
}

export function FormDrawer({
  open,
  title,
  subtitle,
  children,
  dirty,
  saving,
  onCancel,
  onSave,
  errorCount,
  errorMessage,
  saveLabel: idleSaveLabel,
  headerExtra,
  extraFooter,
  secondaryAction,
  size = 'md',
}: Props) {
  const [askDiscard, setAskDiscard] = useState(false);

  function attemptCancel() {
    if (dirty) setAskDiscard(true);
    else onCancel();
  }

  const saveLabel = saving
    ? 'Saving…'
    : errorCount && errorCount > 0
      ? `Save (${errorCount} issue${errorCount === 1 ? '' : 's'})`
      : idleSaveLabel ?? 'Save';

  return (
    <>
      <Sheet open={open} onOpenChange={(o) => { if (!o) attemptCancel(); }}>
        <SheetContent
          side="bottom"
          showCloseButton={false}
          className={cn(
            '!h-[100dvh] lg:!h-full lg:!right-0 lg:!left-auto lg:!top-0 lg:!bottom-0 lg:!w-full rounded-none flex flex-col gap-0 p-0 bg-[#FFF8F0] border-l border-[#E8DECF] shadow-[-20px_0_40px_rgba(26,26,26,0.12)]',
            size === 'lg' ? 'lg:!max-w-[600px]' : 'lg:!max-w-[520px]',
          )}
        >
          <SheetHeader className="px-4 pt-3.5 lg:px-6 lg:pt-5 pb-3.5 border-b border-[#E8DECF] bg-white shrink-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <SheetTitle className="sg text-[22px] lg:text-[24px] font-bold text-[#1A1A1A] leading-tight">
                  {title}
                </SheetTitle>
                {subtitle && (
                  <p className="text-[14px] text-[#5E574C] mt-0.5 leading-snug">{subtitle}</p>
                )}
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={attemptCancel}
                disabled={saving}
                className="inline-flex size-10 shrink-0 items-center justify-center rounded-[10px] border border-[#E3D8C6] bg-white text-[#1A1A1A] hover:bg-[#F5EFE5] transition-colors cursor-pointer disabled:opacity-50"
              >
                <X className="h-[18px] w-[18px]" />
              </button>
            </div>
          </SheetHeader>

          {headerExtra && (
            <div className="bg-white border-b border-[#E8DECF] px-4 lg:px-6 shrink-0">
              {headerExtra}
            </div>
          )}

          {errorMessage && (
            <div className="mx-4 lg:mx-6 mt-3 rounded-[12px] border border-[#E9B4B4] bg-[#FEE2E2] text-[#7F1D1D] p-3 text-[14px] flex items-start gap-2 shrink-0">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <div>{errorMessage}</div>
            </div>
          )}

          <div className="flex-1 overflow-y-auto overflow-x-hidden px-4 lg:px-6 py-4 lg:py-5 space-y-5">
            {children}
          </div>

          <div
            className="border-t border-[#E8DECF] bg-white px-4 lg:px-6 py-3 flex items-center justify-between gap-2 shrink-0"
            style={{ paddingBottom: 'calc(0.75rem + env(safe-area-inset-bottom))' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              {extraFooter}
            </div>
            <div className="flex items-center gap-2 ml-auto shrink-0">
              {secondaryAction ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={secondaryAction.onClick}
                  disabled={saving || secondaryAction.disabled}
                >
                  {secondaryAction.label}
                </Button>
              ) : (
                <Button type="button" variant="outline" onClick={attemptCancel} disabled={saving}>
                  Cancel
                </Button>
              )}
              <Button type="button" onClick={onSave} disabled={saving}>
                {saveLabel}
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <DiscardGuardModal
        open={askDiscard}
        onCancel={() => setAskDiscard(false)}
        onDiscard={() => { setAskDiscard(false); onCancel(); }}
      />
    </>
  );
}

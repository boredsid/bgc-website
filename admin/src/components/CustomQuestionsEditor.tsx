import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Trash2, Plus } from 'lucide-react';
import type { CustomQuestion, CustomQuestionOption } from '@/lib/types';
import { CustomQuestionsPreview } from '@/lib/renderCustomQuestions';

const TYPE_LABELS: Record<CustomQuestion['type'], string> = {
  text: 'Short text',
  checkbox: 'Yes / No',
  select: 'Pick one (dropdown)',
  radio: 'Pick one (radio)',
};

function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

interface Props {
  value: CustomQuestion[];
  onChange: (next: CustomQuestion[]) => void;
  hasRegistrations?: boolean;
}

export default function CustomQuestionsEditor({ value, onChange, hasRegistrations }: Props) {
  const [tab, setTab] = useState<'edit' | 'preview'>('edit');
  const [previewValues, setPreviewValues] = useState<Record<string, string | boolean>>({});

  return (
    <div className="space-y-3">
      {value.length > 0 && (
        <div className="grid grid-cols-2 rounded-xl bg-[#EDE3D3] p-1 gap-1">
          <button
            type="button"
            onClick={() => setTab('edit')}
            className={`py-2 text-sm font-semibold rounded-[9px] transition-colors cursor-pointer ${
              tab === 'edit' ? 'bg-white text-[#1A1A1A] shadow-xs' : 'text-[#5E574C] hover:text-[#1A1A1A]'
            }`}
          >
            Edit ({value.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('preview')}
            className={`py-2 text-sm font-semibold rounded-[9px] transition-colors cursor-pointer ${
              tab === 'preview' ? 'bg-white text-[#1A1A1A] shadow-xs' : 'text-[#5E574C] hover:text-[#1A1A1A]'
            }`}
          >
            Guest preview
          </button>
        </div>
      )}

      {tab === 'edit' || value.length === 0 ? (
        <EditorBody value={value} onChange={onChange} hasRegistrations={hasRegistrations} />
      ) : (
        <div className="fr-card p-4 space-y-3">
          <div className="text-[13px] text-[#5E574C]">
            What guests see on the booking form:
          </div>
          <CustomQuestionsPreview
            questions={value}
            values={previewValues}
            onChange={(id, v) => setPreviewValues((p) => ({ ...p, [id]: v }))}
          />
        </div>
      )}
    </div>
  );
}

function EditorBody({ value, onChange, hasRegistrations }: Props) {
  function update(idx: number, patch: Partial<CustomQuestion>) {
    const next = value.map((q, i) => (i === idx ? { ...q, ...patch } : q));
    onChange(next);
  }

  function remove(idx: number) {
    onChange(value.filter((_, i) => i !== idx));
  }

  function addQuestion() {
    const taken = new Set(value.map((q) => q.id));
    const id = uniqueId(`question-${value.length + 1}`, taken);
    onChange([...value, { id, label: '', type: 'text', required: false }]);
  }

  return (
    <div className="space-y-3">
      {hasRegistrations && value.length > 0 && (
        <div className="fr-card-needs px-3.5 py-2.5 text-[13px] text-[#7A3806]">
          This event already has bookings. Renaming options can mismatch stored answers — change with care.
        </div>
      )}
      {value.map((q, idx) => (
        <div key={idx} className="fr-card p-3.5 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Label className="text-[13px] text-[#5E574C]">Question {idx + 1}</Label>
              <Input
                value={q.label}
                onChange={(e) => update(idx, { label: e.target.value })}
                placeholder="What do you want to ask guests?"
              />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="mt-6 text-[#5E574C] hover:text-[#991B1B]"
              onClick={() => remove(idx)}
              aria-label="Remove question"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex items-end justify-between gap-3 flex-wrap">
            <div className="flex-1 min-w-[11rem] space-y-1.5">
              <Label className="text-[13px] text-[#5E574C]">Answer type</Label>
              <Select
                value={q.type}
                onValueChange={(t) => {
                  const next: Partial<CustomQuestion> = { type: t as CustomQuestion['type'] };
                  if ((t === 'select' || t === 'radio') && !q.options) next.options = [];
                  if (t !== 'select' && t !== 'radio') next.options = undefined;
                  update(idx, next);
                }}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(['text', 'checkbox', 'select', 'radio'] as const).map((t) => (
                    <SelectItem key={t} value={t}>{TYPE_LABELS[t]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2.5 pb-1.5">
              <Switch
                checked={q.required}
                onCheckedChange={(c) => update(idx, { required: c })}
                aria-label="Required"
              />
              <Label className="text-[14px]">Required</Label>
            </div>
          </div>

          {(q.type === 'select' || q.type === 'radio') && (
            <OptionsEditor
              options={q.options || []}
              onChange={(opts) => update(idx, { options: opts })}
            />
          )}
        </div>
      ))}
      <Button type="button" variant="outline" onClick={addQuestion} className="w-full sm:w-auto">
        <Plus className="h-4 w-4" /> Add question
      </Button>
    </div>
  );
}

function OptionsEditor({
  options,
  onChange,
}: {
  options: CustomQuestionOption[];
  onChange: (next: CustomQuestionOption[]) => void;
}) {
  function update(idx: number, patch: Partial<CustomQuestionOption>) {
    onChange(options.map((o, i) => (i === idx ? { ...o, ...patch } : o)));
  }
  function remove(idx: number) {
    onChange(options.filter((_, i) => i !== idx));
  }
  return (
    <div className="border-t border-[#F0E8DC] pt-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-[13px] text-[#5E574C]">Options</Label>
        <span className="text-[12px] text-[#5E574C]">Optional seat cap &amp; ₹ price override</span>
      </div>
      {options.map((o, idx) => (
        <div key={idx} className="flex gap-2 items-center">
          <Input
            className="flex-1 min-w-0"
            value={o.value}
            placeholder="Option label"
            onChange={(e) => update(idx, { value: e.target.value })}
          />
          <Input
            type="number"
            placeholder="Cap"
            aria-label="Option capacity"
            className="w-[4.5rem] sm:w-20 shrink-0"
            value={o.capacity ?? ''}
            onChange={(e) => update(idx, { capacity: e.target.value ? Number(e.target.value) : undefined })}
          />
          <Input
            type="number"
            placeholder="Price"
            aria-label="Option price"
            className="w-[4.75rem] sm:w-24 shrink-0"
            value={o.price ?? ''}
            onChange={(e) => update(idx, { price: e.target.value ? Number(e.target.value) : undefined })}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0 text-[#5E574C] hover:text-[#991B1B]"
            onClick={() => remove(idx)}
            aria-label="Remove option"
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => onChange([...options, { value: '' }])}
      >
        <Plus className="h-4 w-4" /> Add option
      </Button>
    </div>
  );
}

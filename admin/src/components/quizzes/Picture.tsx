import { useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { preparePicture } from '@/lib/quizzes';
import { toast } from 'sonner';

/** A question's picture: add one, or take it off. */
export function Picture({ url, onChange }: { url: string | null; onChange: (url: string | null) => void }) {
  const [uploading, setUploading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  // They may have typed on while it uploaded.
  const latest = useRef(onChange);
  latest.current = onChange;

  async function upload(picked: File | undefined) {
    if (!picked) return;
    setUploading(true);
    try {
      const saved = await fetchAdmin<{ url: string }>('/api/admin/quizzes/image', { method: 'POST', body: JSON.stringify(await preparePicture(picked)) });
      latest.current(saved.url);
    } catch (err) {
      if (err instanceof ApiError) showApiError(err);
      else toast.error('That picture couldn’t be read. Try a PNG or JPG.');
    } finally {
      setUploading(false);
      if (file.current) file.current.value = '';
    }
  }

  if (url) {
    return (
      <div className="relative inline-block">
        <img src={url} alt="Picture for this question" className="max-h-[220px] rounded-[12px] border border-[#E8DECF]" />
        <Button variant="outline" size="icon-sm" className="absolute top-2 right-2" aria-label="Remove picture" onClick={() => onChange(null)}><X /></Button>
      </div>
    );
  }
  return (
    <div>
      <input ref={file} type="file" accept="image/*" className="sr-only" aria-label="Picture" tabIndex={-1} onChange={(e) => void upload(e.target.files?.[0])} />
      <Button variant="outline" size="sm" disabled={uploading} onClick={() => file.current?.click()}><ImagePlus className="h-4 w-4" />{uploading ? 'Adding…' : 'Add a picture'}</Button>
    </div>
  );
}

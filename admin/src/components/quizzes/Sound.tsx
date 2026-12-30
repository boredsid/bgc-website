import { useRef, useState } from 'react';
import { Music, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { toast } from 'sonner';

const LARGEST = 5 * 1024 * 1024;
const readFile = (file: File) => new Promise<string>((ok, no) => {
  const reader = new FileReader();
  reader.onload = () => ok(String(reader.result));
  reader.onerror = () => no(reader.error);
  reader.readAsDataURL(file);
});

/** A question's sound. The host plays it on the big screen. */
export function Sound({ url, onChange }: { url: string | undefined; onChange: (url: string | undefined) => void }) {
  const [uploading, setUploading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const latest = useRef(onChange);
  latest.current = onChange;

  async function upload(picked: File | undefined) {
    if (!picked) return;
    if (picked.size > LARGEST) return void toast.error('That sound is over 5 MB. Trim it to the part you need.');
    setUploading(true);
    try {
      const data = await readFile(picked);
      const saved = await fetchAdmin<{ url: string }>('/api/admin/quizzes/sound', { method: 'POST', body: JSON.stringify({ content_type: picked.type, data_base64: data.slice(data.indexOf(',') + 1) }) });
      latest.current(saved.url);
    } catch (err) {
      if (err instanceof ApiError) showApiError(err);
      else toast.error('That sound couldn’t be read. Try an MP3.');
    } finally {
      setUploading(false);
      if (file.current) file.current.value = '';
    }
  }

  if (url) {
    return (
      <div className="flex items-center gap-2 w-full max-w-[420px]">
        <audio controls preload="none" src={url} className="h-11 flex-1 min-w-0" />
        <Button variant="outline" size="icon-sm" aria-label="Remove sound" onClick={() => onChange(undefined)}><X /></Button>
      </div>
    );
  }
  return (
    <div>
      <input ref={file} type="file" accept="audio/*,.mp3,.m4a" className="sr-only" aria-label="Sound" tabIndex={-1} onChange={(e) => void upload(e.target.files?.[0])} />
      <Button variant="outline" size="sm" disabled={uploading} onClick={() => file.current?.click()}><Music className="h-4 w-4" />{uploading ? 'Adding…' : 'Add a sound'}</Button>
    </div>
  );
}

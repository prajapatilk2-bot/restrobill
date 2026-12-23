import React, { useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Button } from './index';

/** The biggest the finished picture may be, as text. The server accepts a little more than this. */
const MAX_CHARS = 300_000;

/** Draws the picture smaller (and lighter) until it is small enough to keep inside the record. */
async function shrink(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That picture could not be read.'));
      i.src = url;
    });
    for (const [edge, quality] of [[1100, 0.72], [900, 0.65], [720, 0.6], [560, 0.55], [420, 0.5]] as const) {
      const scale = Math.min(1, edge / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('This browser can not shrink the picture.');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const out = canvas.toDataURL('image/jpeg', quality);
      if (out.length <= MAX_CHARS) return out;
    }
    throw new Error('That picture is too big to keep. Take it again a little further away.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * "Take a photo of the bill". On a phone this opens the camera; on a computer it asks for a picture file. The picture is
 * shrunk here, so a big phone photo never has to travel over a slow connection.
 */
export function PhotoPicker({ value, onChange, label = 'Photo of the bill' }: { value: string; onChange: (dataUrl: string) => void; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const pick = async (file: File | null): Promise<void> => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast.error('Please choose a picture.'); return; }
    setBusy(true);
    try { onChange(await shrink(file)); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); if (input.current) input.current.value = ''; }
  };

  return (
    <div className="space-y-2">
      <div className="text-sm font-medium text-gray-700">{label}</div>
      <input ref={input} type="file" accept="image/*" capture="environment" className="hidden" data-testid="photo-file" onChange={(e) => void pick(e.target.files?.[0] ?? null)} />
      <div className="flex items-center gap-3">
        {value
          ? <img src={value} alt="The bill" data-testid="photo-preview" className="h-16 w-16 object-cover border rounded" />
          : <div className="h-16 w-16 border rounded grid place-items-center text-xs text-gray-400">No photo</div>}
        <Button type="button" variant="secondary" size="sm" loading={busy} data-testid="photo-take" onClick={() => input.current?.click()}>{value ? 'Take it again' : '📷 Take a photo'}</Button>
        {value && <Button type="button" variant="ghost" size="sm" data-testid="photo-remove" onClick={() => onChange('')}>Remove</Button>}
      </div>
    </div>
  );
}

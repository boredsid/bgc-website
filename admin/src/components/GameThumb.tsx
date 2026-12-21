import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';

const TILE_PALETTES = [
  { bg: '#F2E6C7', fg: '#6B4E10' },
  { bg: '#CFE3F2', fg: '#1E4F78' },
  { bg: '#D9ECD9', fg: '#1F5B2E' },
  { bg: '#F3D2B3', fg: '#7A3505' },
  { bg: '#E9E3D6', fg: '#3B362F' },
  { bg: '#D7E8E4', fg: '#1F5048' },
  { bg: '#F5D6D6', fg: '#7F1D1D' },
  { bg: '#E7DDF5', fg: '#4B3A7A' },
];

export function gameTileStyle(title: string) {
  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) | 0;
  return TILE_PALETTES[Math.abs(hash) % TILE_PALETTES.length];
}

export function gameMonogram(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'BG';
  if (words.length === 1) return words[0].slice(0, 2);
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export function bggGameUrl(bggId?: number | null): string | null {
  return typeof bggId === 'number' && Number.isInteger(bggId) && bggId > 0
    ? `https://boardgamegeek.com/boardgame/${bggId}`
    : null;
}

const SIZE_CLASS = {
  sm: 'w-10 h-10 rounded-lg text-sm',
  md: 'w-12 h-12 rounded-xl text-[18px]',
  lg: 'w-14 h-14 rounded-xl text-[22px]',
  xl: 'w-[72px] h-[72px] rounded-2xl text-[28px]',
} as const;

export interface GameThumbProps {
  title: string;
  imageUrl?: string | null;
  size?: keyof typeof SIZE_CLASS;
  className?: string;
}

export function GameThumb({ title, imageUrl, size = 'md', className }: GameThumbProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [imageUrl]);

  const showImg = Boolean(imageUrl) && !failed;
  if (showImg) {
    return (
      <span
        className={cn(
          'flex items-center justify-center overflow-hidden bg-[#FBF7F1] border border-[#E5DACB] shrink-0 p-0.5',
          SIZE_CLASS[size],
          className,
        )}
      >
        <img
          src={imageUrl!}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="max-h-full max-w-full object-contain rounded-[4px]"
        />
      </span>
    );
  }

  const tile = gameTileStyle(title);
  return (
    <span
      className={cn(
        'flex items-center justify-center sg font-bold shrink-0',
        SIZE_CLASS[size],
        className,
      )}
      style={{ background: tile.bg, color: tile.fg }}
    >
      {gameMonogram(title)}
    </span>
  );
}

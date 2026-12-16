import { cn } from '@/lib/utils';

const PALETTES = [
  { bg: '#E3EFEC', fg: '#1F5048' }, // teal
  { bg: '#FDE7D3', fg: '#8A3B06' }, // warm peach
  { bg: '#ECE7F5', fg: '#4B3A7A' }, // soft lavender
  { bg: '#F2E6C7', fg: '#6B4E10' }, // warm ochre
  { bg: '#CFE3F2', fg: '#1E4F78' }, // sky
  { bg: '#D9ECD9', fg: '#1F5B2E' }, // sage
  { bg: '#F3D2B3', fg: '#7A3505' }, // terracotta
  { bg: '#E9E3D6', fg: '#3B362F' }, // sand
];

function hashName(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) >>> 0;
  }
  return h;
}

export function getInitials(label: string | null | undefined, isGame = false): string {
  const clean = (label || '').trim();
  if (!clean) return '?';
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  if (isGame && clean.length >= 2) {
    return clean[0].toUpperCase() + clean[1].toLowerCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

interface InitialsAvatarProps {
  name: string | null | undefined;
  shape?: 'circle' | 'tile';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  tone?: 'auto' | 'teal';
  className?: string;
}

const SIZE_CLASSES = {
  sm: 'w-10 h-10 text-[13px]',
  md: 'w-12 h-12 text-[16px]',
  lg: 'w-14 h-14 text-[22px]',
  xl: 'w-16 h-16 text-[24px]',
};

export function InitialsAvatar({ name, shape = 'circle', size = 'sm', tone = 'auto', className }: InitialsAvatarProps) {
  const palette = tone === 'teal' ? PALETTES[0] : PALETTES[hashName(name || '?') % PALETTES.length];
  const initials = getInitials(name, shape === 'tile');
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex items-center justify-center font-bold shrink-0 select-none',
        shape === 'tile' ? 'rounded-[10px] sg' : 'rounded-full',
        SIZE_CLASSES[size],
        className,
      )}
      style={{ background: palette.bg, color: palette.fg }}
    >
      {initials}
    </span>
  );
}

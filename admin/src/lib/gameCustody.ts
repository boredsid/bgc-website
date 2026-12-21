import type { Game } from './types';

export type GameCustodyKind = 'with_owner' | 'bgc_stored' | 'bgc_shelf' | 'lent_out';

export interface GameCustody {
  kind: GameCustodyKind;
  /** Trimmed owner name when member-owned, or null when owned by BGC / unspecified. */
  owner: string | null;
  /** Trimmed name of the person physically holding the game, or null if unassigned on a central shelf. */
  holder: string | null;
  isBgcOwned: boolean;
  isMemberOwned: boolean;
  /** True only for member-owned games currently held by someone other than their owner. */
  isLentOut: boolean;
}

export function getGameCustody(game: Pick<Game, 'owned_by' | 'currently_with'>): GameCustody {
  const rawOwner = game.owned_by?.trim() || '';
  const isBgcOwned = !rawOwner || rawOwner.toLowerCase() === 'bgc';
  const owner = isBgcOwned ? null : rawOwner;

  const rawHolder = game.currently_with?.trim() || '';
  const holderIsUnassigned =
    !rawHolder || rawHolder.toLowerCase() === 'bgc' || rawHolder.toLowerCase() === 'shelf';
  const holder = holderIsUnassigned ? null : rawHolder;

  if (isBgcOwned) {
    return {
      kind: holder ? 'bgc_stored' : 'bgc_shelf',
      owner: null,
      holder,
      isBgcOwned: true,
      isMemberOwned: false,
      isLentOut: false,
    };
  }

  if (!holder || holder.toLowerCase() === owner!.toLowerCase()) {
    return {
      kind: 'with_owner',
      owner,
      holder: owner,
      isBgcOwned: false,
      isMemberOwned: true,
      isLentOut: false,
    };
  }

  return {
    kind: 'lent_out',
    owner,
    holder,
    isBgcOwned: false,
    isMemberOwned: true,
    isLentOut: true,
  };
}

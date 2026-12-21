import { describe, expect, it } from 'vitest';
import { getGameCustody } from './gameCustody';

describe('getGameCustody', () => {
  it('treats member-owned games held by the same owner as with_owner, not lent out', () => {
    expect(getGameCustody({ owned_by: 'Siddhant', currently_with: 'Siddhant' })).toEqual({
      kind: 'with_owner',
      owner: 'Siddhant',
      holder: 'Siddhant',
      isBgcOwned: false,
      isMemberOwned: true,
      isLentOut: false,
    });
    expect(getGameCustody({ owned_by: ' Suranjana ', currently_with: 'suranjana' }).kind).toBe('with_owner');
    expect(getGameCustody({ owned_by: 'Bob', currently_with: null })).toEqual({
      kind: 'with_owner',
      owner: 'Bob',
      holder: 'Bob',
      isBgcOwned: false,
      isMemberOwned: true,
      isLentOut: false,
    });
  });

  it('treats member-owned games held by someone else as lent_out', () => {
    expect(getGameCustody({ owned_by: 'Siddhant', currently_with: 'Amrit' })).toEqual({
      kind: 'lent_out',
      owner: 'Siddhant',
      holder: 'Amrit',
      isBgcOwned: false,
      isMemberOwned: true,
      isLentOut: true,
    });
  });

  it('treats BGC-owned games held by a person as bgc_stored, not lent out', () => {
    expect(getGameCustody({ owned_by: 'BGC', currently_with: 'Suranjana' })).toEqual({
      kind: 'bgc_stored',
      owner: null,
      holder: 'Suranjana',
      isBgcOwned: true,
      isMemberOwned: false,
      isLentOut: false,
    });
    expect(getGameCustody({ owned_by: null, currently_with: 'Siddhant' }).kind).toBe('bgc_stored');
    expect(getGameCustody({ owned_by: 'bgc', currently_with: 'Amrit' }).isLentOut).toBe(false);
  });

  it('treats BGC-owned games with blank/BGC/shelf holder as bgc_shelf', () => {
    expect(getGameCustody({ owned_by: 'BGC', currently_with: null }).kind).toBe('bgc_shelf');
    expect(getGameCustody({ owned_by: 'BGC', currently_with: 'BGC' }).kind).toBe('bgc_shelf');
    expect(getGameCustody({ owned_by: null, currently_with: 'shelf' }).kind).toBe('bgc_shelf');
  });
});

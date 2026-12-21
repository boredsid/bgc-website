import { describe, it, expect } from 'vitest';
import {
  validateEvent, validateGame, validateGuildMember,
  validateRegistration, validateUser, validateManualRegistration,
  parseRupees, parsePhone, type ValidationErrors,
} from './validation';

describe('parsePhone', () => {
  it('strips non-digits and a leading 91', () => {
    expect(parsePhone('+91 98765 43210')).toBe('9876543210');
    expect(parsePhone('919876543210')).toBe('9876543210');
    expect(parsePhone('98765-43210')).toBe('9876543210');
  });
  it('returns the digits as-is when no leading 91 and not 12 digits', () => {
    expect(parsePhone('9876543210')).toBe('9876543210');
    expect(parsePhone('123')).toBe('123');
  });
});

describe('parseRupees', () => {
  it('strips ₹ and whitespace', () => {
    expect(parseRupees('₹100')).toBe(100);
    expect(parseRupees('  ₹ 1,500 ')).toBe(1500);
    expect(parseRupees('250')).toBe(250);
  });
  it('returns null for empty / invalid input', () => {
    expect(parseRupees('')).toBeNull();
    expect(parseRupees('abc')).toBeNull();
  });
});

describe('validateEvent', () => {
  const valid = {
    name: 'Game night', date: '2026-09-01T19:00:00.000Z',
    capacity: 30, price: 200, venue_name: 'BGC HQ',
  };
  it('returns no errors for a valid event', () => {
    expect(Object.keys(validateEvent(valid))).toHaveLength(0);
  });
  it('requires a name', () => {
    expect(validateEvent({ ...valid, name: '   ' }).name).toBe('Please enter a name.');
  });
  it('requires capacity ≥ 1', () => {
    expect(validateEvent({ ...valid, capacity: 0 }).capacity).toBe('Capacity must be at least 1.');
  });
  it('rejects negative price', () => {
    expect(validateEvent({ ...valid, price: -1 }).price).toBe('Price cannot be negative.');
  });
  it('requires a date', () => {
    expect(validateEvent({ ...valid, date: '' }).date).toBe('Please pick a date and time.');
  });
  it('requires a full HTTP(S) URL for externally managed events', () => {
    const external = { ...valid, externally_managed: true, capacity: 0, external_registration_url: '' };
    expect(validateEvent(external).external_registration_url).toBe('Please enter the partner registration URL.');
    expect(validateEvent({ ...external, external_registration_url: 'ttrpgcon.example/register' }).external_registration_url)
      .toBe('Enter a valid URL, including https://.');
    expect(validateEvent({ ...external, external_registration_url: 'https://ttrpgcon.example/register' }))
      .toEqual({});
  });
  it('does not require capacity or price for externally managed events', () => {
    expect(validateEvent({
      ...valid,
      externally_managed: true,
      external_registration_url: 'https://ttrpgcon.example/register',
      capacity: 0,
      price: -1,
    })).toEqual({});
  });
  it('leaves the Google Photos album optional', () => {
    expect(validateEvent({ ...valid, google_photos_url: '  ' })).toEqual({});
  });
  it('accepts an album share link, short or long', () => {
    expect(validateEvent({ ...valid, google_photos_url: 'https://photos.app.goo.gl/QKGRYqfdS15bj8Kr5' })).toEqual({});
    expect(validateEvent({ ...valid, google_photos_url: 'https://photos.google.com/share/AF1Qip?key=dEVw' })).toEqual({});
  });
  it('names the likely mix-up when the album link is wrong', () => {
    const err = (url: string) => validateEvent({ ...valid, google_photos_url: url }).google_photos_url;
    expect(err('https://photos.google.com/album/AF1Qip')).toMatch(/private address/);
    expect(err('https://photos.google.com/share/AF1Qip/photo/AF1Qx?key=dEVw')).toMatch(/one photo/);
    expect(err('https://drive.google.com/drive/folders/11e')).toMatch(/Google Drive link/);
    expect(err('photos.app.goo.gl/QKGR')).toMatch(/whole link/);
  });
});

describe('validateGame', () => {
  it('requires a title', () => {
    expect(validateGame({ title: '' }).title).toBe('Please enter a title.');
    expect(validateGame({ title: 'Catan' }).title).toBeUndefined();
  });

  it('validates optional BGG ID, year published, and image URL', () => {
    expect(
      validateGame({
        title: 'Cascadia',
        bgg_id: 295947,
        year_published: 2021,
        image_url: 'https://cf.geekdo-images.com/cascadia.jpg',
      }),
    ).toEqual({});

    expect(
      validateGame({
        title: 'Local Indie Game',
        bgg_id: null,
        year_published: null,
        image_url: '  ',
      }),
    ).toEqual({});

    expect(validateGame({ title: 'X', bgg_id: 0 }).bgg_id).toMatch(/positive whole number/);
    expect(validateGame({ title: 'X', bgg_id: 12.5 }).bgg_id).toMatch(/positive whole number/);
    expect(validateGame({ title: 'X', year_published: 1700 }).year_published).toMatch(/1800 and 2100/);
    expect(validateGame({ title: 'X', year_published: 2021.5 }).year_published).toMatch(/1800 and 2100/);
    expect(validateGame({ title: 'X', image_url: 'http://example.com/a.jpg' }).image_url).toMatch(/https:\/\//);
    expect(validateGame({ title: 'X', image_url: 'not-a-url' }).image_url).toMatch(/valid image link/);
  });
});

describe('validateGuildMember', () => {
  const valid = { tier: 'initiate', amount: 500, status: 'paid', starts_at: '2026-05-01', expires_at: '2026-08-01', plus_ones_used: 0 };
  it('returns no errors for valid input', () => {
    expect(Object.keys(validateGuildMember(valid))).toHaveLength(0);
  });
  it('flags expires_at before starts_at', () => {
    const errs = validateGuildMember({ ...valid, expires_at: '2026-04-01' });
    expect(errs.expires_at).toBe('Expiry must be after the start date.');
  });
  it('rejects negative plus_ones_used', () => {
    expect(validateGuildMember({ ...valid, plus_ones_used: -1 }).plus_ones_used).toBe('Tag-alongs used cannot be negative.');
    expect(validateGuildMember({ ...valid, tier: 'pathfinder' })).toEqual({});
  });
});

describe('validateRegistration', () => {
  const valid = { name: 'A', phone: '9876543210', email: '', seats: 1, total_amount: 100, payment_status: 'pending' as const };
  it('valid for minimal input', () => {
    expect(Object.keys(validateRegistration(valid))).toHaveLength(0);
  });
  it('requires a name', () => {
    expect(validateRegistration({ ...valid, name: '' }).name).toBe('Please enter a name.');
  });
  it('requires a 10-digit phone', () => {
    expect(validateRegistration({ ...valid, phone: '1234' }).phone).toBe('Phone must be 10 digits.');
  });
  it('requires seats ≥ 1', () => {
    expect(validateRegistration({ ...valid, seats: 0 }).seats).toBe('Seats must be at least 1.');
  });
  it('rejects malformed email when provided', () => {
    expect(validateRegistration({ ...valid, email: 'not-an-email' }).email).toBe('Please enter a valid email.');
  });
});

describe('validateManualRegistration', () => {
  it('requires an event_id', () => {
    const errs = validateManualRegistration({ event_id: '', name: 'A', phone: '9876543210', email: '', seats: 1 });
    expect(errs.event_id).toBe('Please pick an event.');
  });
});

describe('validateUser', () => {
  it('requires a 10-digit phone', () => {
    expect(validateUser({ name: 'A', phone: '1', email: null }).phone).toBe('Phone must be 10 digits.');
  });
  it('rejects malformed email', () => {
    expect(validateUser({ name: 'A', phone: '9876543210', email: 'x' }).email).toBe('Please enter a valid email.');
  });
});

describe('ValidationErrors type compiles', () => {
  it('keys to optional strings', () => {
    const errs: ValidationErrors = { name: 'Bad' };
    expect(errs.name).toBe('Bad');
  });
});

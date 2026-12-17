import { describe, it, expect } from 'vitest';
import { validateReadOnlySql } from './sql-guard';

describe('validateReadOnlySql', () => {
  it('accepts standard SELECT and CTE WITH queries and strips a single trailing semicolon', () => {
    const simple = validateReadOnlySql('  SELECT id, name FROM events WHERE is_published = true;  ');
    expect(simple.ok).toBe(true);
    if (simple.ok) {
      expect(simple.sql).toBe('SELECT id, name FROM events WHERE is_published = true');
    }

    const cte = validateReadOnlySql(`
      WITH totals AS (
        SELECT event_id, SUM(seats) AS total_seats
        FROM registrations
        WHERE payment_status = 'confirmed'
        GROUP BY event_id
      )
      SELECT e.name, t.total_seats FROM events e JOIN totals t ON t.event_id = e.id
    `);
    expect(cte.ok).toBe(true);
  });

  it('allows blocked words inside single-quoted string literals', () => {
    const res = validateReadOnlySql(
      "SELECT name FROM events WHERE name ILIKE '%Drop-in%' OR description ILIKE '%Update Set%'",
    );
    expect(res.ok).toBe(true);
  });

  it('rejects empty queries, comments, and multi-statement queries', () => {
    expect(validateReadOnlySql('').ok).toBe(false);
    expect(validateReadOnlySql('SELECT 1; DROP TABLE users').ok).toBe(false);
    expect(validateReadOnlySql('SELECT 1 -- trailing comment').ok).toBe(false);
    expect(validateReadOnlySql('SELECT /* inline */ 1').ok).toBe(false);
  });

  it('rejects mutating statements and dangerous Postgres functions', () => {
    expect(validateReadOnlySql('DELETE FROM registrations').ok).toBe(false);
    expect(validateReadOnlySql('UPDATE events SET price_inr = 0').ok).toBe(false);
    expect(validateReadOnlySql('INSERT INTO users (name) VALUES (\'x\')').ok).toBe(false);
    expect(validateReadOnlySql('WITH d AS (DELETE FROM leads RETURNING *) SELECT * FROM d').ok).toBe(false);
    expect(validateReadOnlySql('SELECT pg_sleep(10)').ok).toBe(false);
    expect(validateReadOnlySql("SELECT set_config('statement_timeout', '0', false)").ok).toBe(false);
    expect(validateReadOnlySql("SELECT pg_read_file('/etc/passwd')").ok).toBe(false);
  });

  it('rejects queries over 4000 characters', () => {
    const huge = `SELECT '${'a'.repeat(4100)}'`;
    expect(validateReadOnlySql(huge).ok).toBe(false);
  });
});

const MAX_SQL_LENGTH = 4000;

const FORBIDDEN_KEYWORD_RE =
  /\b(insert|update|delete|merge|drop|alter|create|truncate|grant|revoke|copy|call|execute|prepare|deallocate|vacuum|reindex|cluster|listen|notify|set_config|pg_sleep|pg_read_file|pg_read_binary_file|pg_ls_dir|pg_stat_file|pg_terminate_backend|pg_cancel_backend|dblink|lo_import|lo_export|lo_unlink)\b/i;

const COMMENT_RE = /(--|\/\*|\*\/)/;

/**
 * Strip single-quoted SQL string literals (including escaped '' quotes) before
 * running structural keyword/semicolon checks so legitimate filters such as
 * `venue_name ILIKE '%Drop-in%'` never false-positive.
 */
function stripSingleQuotedStrings(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'/g, "''");
}

export type SqlValidationResult =
  | { ok: true; sql: string }
  | { ok: false; error: string };

export function validateReadOnlySql(rawSql: string): SqlValidationResult {
  if (typeof rawSql !== 'string' || rawSql.trim().length === 0) {
    return { ok: false, error: 'SQL query is empty.' };
  }

  if (rawSql.length > MAX_SQL_LENGTH) {
    return { ok: false, error: `SQL query exceeds maximum length of ${MAX_SQL_LENGTH} characters.` };
  }

  // Allow at most a single trailing semicolon.
  const clean = rawSql.trim().replace(/;\s*$/, '');
  if (!clean) {
    return { ok: false, error: 'SQL query is empty.' };
  }

  const noStrings = stripSingleQuotedStrings(clean);

  if (noStrings.includes(';')) {
    return { ok: false, error: 'Only a single SELECT/WITH statement is allowed (no semicolons).' };
  }

  if (COMMENT_RE.test(noStrings)) {
    return { ok: false, error: 'SQL comments (-- or /* */) are not allowed.' };
  }

  if (!/^(select|with)\s/i.test(noStrings)) {
    return { ok: false, error: 'Only SELECT or WITH read-only queries are allowed.' };
  }

  const forbiddenMatch = noStrings.match(FORBIDDEN_KEYWORD_RE);
  if (forbiddenMatch) {
    return {
      ok: false,
      error: `Disallowed keyword or function "${forbiddenMatch[1]}" in read-only analytics query.`,
    };
  }

  return { ok: true, sql: clean };
}

// One-off: turns the "BGC corporate pipeline" sheet into SQL that adds each
// company as a corporate lead (migration 055). Delete it once that has run.
//
//   cd worker && npx vite-node scripts/corporate-leads-from-sheet.ts sheet.json leads.sql
//
// sheet.json is { "outbound": [[...]], "past_clients": [[...]] }: the values of the
// two tabs, header row first, as the Sheets connector returns them. Keep both files
// out of this repo, which is public. Ids come from the company name, so running the
// SQL twice adds nothing twice.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { leadDomains } from '../src/corporate-leads';

// When the January emails went out, and a week later.
const SENT_AT = '2027-01-05T09:00:00+05:30';
const FOLLOW_UP_ON = '2027-01-12';

const TYPES: Record<string, string> = {
  'Funded startup': 'startup', Startup: 'startup', 'VC fund': 'vc_fund', Community: 'community', Workspace: 'workspace',
};
const CAMPAIGNS: Record<string, string> = { 'Funded startup': 'startup', 'VC fund': 'vc', Community: 'community' };

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Give the sheet JSON and the SQL file to write.');
const sheet = JSON.parse(readFileSync(input, 'utf8')) as { outbound: string[][]; past_clients: string[][] };

const idFor = (text: string) => {
  const h = createHash('sha256').update(text).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

function records(rows: string[][], needed: string[]): Record<string, string>[] {
  const [header, ...rest] = rows;
  for (const name of needed) if (!header.includes(name)) throw new Error(`The sheet has no "${name}" column any more.`);
  return rest.map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()]))).filter((r) => r.Company);
}

const adds: string[] = [];
const notes: string[] = [];
const sent: string[] = [];

function add(lead: Record<string, unknown> & { company: string }, note: string) {
  const id = idFor(`corporate-lead:${lead.company}`);
  const body = JSON.stringify({ id, direction: 'outbound', ...lead });
  adds.push(`select public.corporate_lead_add(${quote(body)}::jsonb, null);`);
  if (note) {
    notes.push(`select public.corporate_lead_log(p_action_id => '${idFor(`note:${id}`)}', p_lead_ids => array['${id}']::uuid[], `
      + `p_kind => 'note', p_actor => null, p_body => ${quote(note)});`);
  }
  return id;
}

for (const r of records(sheet.outbound, ['Company', 'Type', 'Why now', 'Link to us', 'Who to contact', 'Website', 'Contact email', 'Email found on', 'Email template', 'Mention in email', 'Status', 'Source', 'Notes'])) {
  const type = TYPES[r.Type];
  const campaign = CAMPAIGNS[r['Email template']];
  if (!type || !campaign) throw new Error(`${r.Company}: unknown type "${r.Type}" or template "${r['Email template']}".`);
  const email = r['Contact email'].toLowerCase() || null;
  const own = r.Notes.replace(/\s*Gmail draft ready in hello@ \([^)]*\)\./g, '').replace(/\s*Sent 5 Jan\./g, '').trim();
  // Where the address was found matters only when it wasn't, or when it's an odd inbox.
  const found = r['Email found on'].replace(/https?:\/\/\S+/g, '').replace(/^\s*\(|\)\s*$/g, '').trim();
  const id = add({
    company: r.Company, company_type: type, channel: email ? 'email' : 'linkedin', source: `outreach-jan27-${campaign}`,
    website: r.Website || null, email, domains: leadDomains(r.Website, email),
    contact_role: r['Who to contact'] || null,
    why_now: [r['Why now'], r['Link to us']].filter(Boolean).join(' ') || null,
    mention: r['Mention in email'] || null, research_url: r.Source || null,
  }, [own, found].filter(Boolean).join(' '));
  if (r.Status === 'Reached out') sent.push(id);
  else if (r.Status !== 'Not contacted') throw new Error(`${r.Company}: don't know what to do with the status "${r.Status}".`);
}

for (const r of records(sheet.past_clients, ['Company', 'Type', 'Status', 'Next step', 'Who booked it (fill in)'])) {
  const type = TYPES[r.Type];
  if (!type) throw new Error(`${r.Company}: unknown type "${r.Type}".`);
  if (r.Status !== 'Not contacted') throw new Error(`${r.Company}: don't know what to do with the status "${r.Status}".`);
  add({
    company: r.Company, company_type: type, channel: 'email', source: 'outreach-jan27-pastclient',
    contact_name: r['Who booked it (fill in)'] || null, why_now: r['Next step'] || null,
  }, '');
}

const logSent = sent.length === 0 ? [] : [
  `select public.corporate_lead_log(p_action_id => '${idFor('sent:2027-01-05')}', p_lead_ids => array[${sent.map((s) => `'${s}'`).join(',')}]::uuid[], `
  + `p_kind => 'wrote', p_actor => null, p_channel => 'email', p_body => 'January outreach email', p_happened_at => '${SENT_AT}', p_follow_up_on => '${FOLLOW_UP_ON}');`,
];
writeFileSync(output, ['begin;', ...adds, ...notes, ...logSent, 'commit;', ''].join('\n'));
console.log(`${adds.length} companies, ${sent.length} emailed on 5 January, ${notes.length} with a note.`);

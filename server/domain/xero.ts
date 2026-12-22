// Xero (build guide R5): a farm owner connects the farm's Xero organisation, and Pulse sends chosen
// expenses to it as DRAFT bills for the bookkeeper to check and approve. Nothing is approved or paid
// from Pulse. Until the business has registered a Xero app, the same expenses can be downloaded as a
// plain CSV (expensesCsv), which is not Xero's own import template.
//
// From Xero's developer documentation (read 2026-12-22):
// - standard authorization code flow: https://login.xero.com/identity/connect/authorize, token from
//   https://identity.xero.com/connect/token with Basic client_id:client_secret; access tokens last
//   30 minutes, refresh tokens 60 days, and a refresh token needs the offline_access scope
// - tenants from GET https://api.xero.com/connections (filter ?authEventId= from the access token)
// - API calls carry "Authorization: Bearer" and "xero-tenant-id"
// - granular scopes: accounting.invoices (bills), accounting.contacts, accounting.settings.read
//   (accounts); broad accounting.transactions is deprecated (available until September 2027)
// - a bill is an Invoice of Type ACCPAY; Status DRAFT is the default; only ContactID goes in Contact;
//   LineAmountTypes is Exclusive, Inclusive or NoTax
// - Contacts: searchTerm does a case-insensitive search; Name is required to create one
// - Accounts: Code, Name, Class (EXPENSE ...), Status (ACTIVE ...)
import crypto from 'crypto';
import { sql } from 'drizzle-orm';
import { db } from '../db';
import { MapError, rowsOf } from './farm-map';

const AUTHORIZE_URL = 'https://login.xero.com/identity/connect/authorize';
const TOKEN_URL = 'https://identity.xero.com/connect/token';
const API = 'https://api.xero.com';
export const XERO_SCOPES = 'offline_access accounting.invoices accounting.contacts accounting.settings.read';
const STATE_MINUTES = 10;

export function xeroConfigured() {
  return !!(process.env.XERO_CLIENT_ID && process.env.XERO_CLIENT_SECRET && process.env.XERO_REDIRECT_URI);
}

function config() {
  if (!xeroConfigured()) throw new MapError('Xero isn\'t set up on this server yet: it needs the business\'s Xero app details (XERO_CLIENT_ID, XERO_CLIENT_SECRET, XERO_REDIRECT_URI)', 503);
  return { id: process.env.XERO_CLIENT_ID!, secret: process.env.XERO_CLIENT_SECRET!, redirect: process.env.XERO_REDIRECT_URI! };
}

// ----- token storage: AES-256-GCM with a key from XERO_TOKEN_KEY, else derived from SESSION_SECRET
function key() {
  const base = process.env.XERO_TOKEN_KEY || process.env.SESSION_SECRET;
  if (!base) throw new MapError('The server has no secret to protect Xero tokens with', 503);
  return crypto.createHash('sha256').update(`pulse-xero:${base}`).digest();
}
export function seal(value: unknown): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map(b => b.toString('base64')).join('.');
}
export function unseal<T>(text: string): T {
  const [iv, tag, body] = text.split('.').map(s => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(body), d.final()]).toString('utf8'));
}

// ----- the sign-in round trip. state is signed, names the farm and person, and expires.
function sign(payload: string) {
  return crypto.createHmac('sha256', key()).update(payload).digest('base64url');
}
export function connectUrl(farmId: string, userId: string): string {
  const c = config();
  const payload = Buffer.from(JSON.stringify({ f: farmId, u: userId, t: Date.now(), n: crypto.randomBytes(8).toString('hex') })).toString('base64url');
  const state = `${payload}.${sign(payload)}`;
  const q = new URLSearchParams({ response_type: 'code', client_id: c.id, redirect_uri: c.redirect, scope: XERO_SCOPES, state });
  return `${AUTHORIZE_URL}?${q}`;
}
export function readState(state: string): { farmId: string; userId: string } {
  const [payload, mac] = String(state ?? '').split('.');
  const expected = payload ? sign(payload) : '';
  const good = !!payload && !!mac && mac.length === expected.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected));
  if (!good) throw new MapError('The Xero sign-in link is not valid. Start again from Pulse.');
  const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (Date.now() - p.t > STATE_MINUTES * 60_000) throw new MapError('The Xero sign-in took too long. Start again from Pulse.');
  return { farmId: p.f, userId: p.u };
}

type Tokens = { access_token: string; refresh_token: string; expires_at: number };

async function tokenRequest(body: Record<string, string>): Promise<Tokens & { raw: any }> {
  const c = config();
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${c.id}:${c.secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  const raw = await res.json().catch(() => ({}));
  if (!res.ok || !raw.access_token) throw new MapError(`Xero didn't accept the sign-in (${raw.error ?? res.status})`, 502);
  return { access_token: raw.access_token, refresh_token: raw.refresh_token, expires_at: Date.now() + Number(raw.expires_in ?? 1800) * 1000, raw };
}

/** Finish the sign-in: swap the code for tokens and keep the organisation the owner picked */
export async function finishConnect(farmId: string, userId: string, code: string) {
  const c = config();
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: c.redirect });
  if (!t.refresh_token) throw new MapError('Xero gave no refresh token, so the link would only last 30 minutes', 502);
  let eventId: string | undefined;
  try { eventId = JSON.parse(Buffer.from(t.access_token.split('.')[1], 'base64url').toString('utf8')).authentication_event_id; } catch { /* not needed */ }
  const res = await fetch(`${API}/connections${eventId ? `?authEventId=${encodeURIComponent(eventId)}` : ''}`, {
    headers: { Authorization: `Bearer ${t.access_token}`, 'Content-Type': 'application/json' },
  });
  const conns = (await res.json().catch(() => [])) as any[];
  const org = Array.isArray(conns) ? conns.find(x => x.tenantType === 'ORGANISATION') : undefined;
  if (!org) throw new MapError('No Xero organisation was chosen. Connect again and pick the farm\'s organisation.');
  await db.execute(sql`
    INSERT INTO xero_connections (farm_id, tenant_id, tenant_name, tokens, scopes, connected_by)
    VALUES (${farmId}, ${org.tenantId}, ${org.tenantName ?? null}, ${seal({ access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at })}, ${XERO_SCOPES}, ${userId})
    ON CONFLICT (farm_id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id, tenant_name = EXCLUDED.tenant_name, tokens = EXCLUDED.tokens,
      scopes = EXCLUDED.scopes, connected_by = EXCLUDED.connected_by, connected_at = now(), refreshed_at = NULL`);
  return { tenantName: org.tenantName ?? null };
}

export async function connection(farmId: string) {
  const [row] = rowsOf(await db.execute(sql`
    SELECT tenant_id AS "tenantId", tenant_name AS "tenantName", tokens, connected_at AS "connectedAt",
           (SELECT COALESCE(NULLIF(u.name, ''), u.email) FROM users u WHERE u.id = x.connected_by) AS "connectedBy"
    FROM xero_connections x WHERE farm_id = ${farmId}`)) as any[];
  return row ?? null;
}

export async function status(farmId: string) {
  const c = await connection(farmId);
  return { configured: xeroConfigured(), connected: !!c, tenantName: c?.tenantName ?? null, connectedAt: c?.connectedAt ?? null, connectedBy: c?.connectedBy ?? null };
}

export async function disconnect(farmId: string) {
  // Pulse forgets the tokens; the owner can also remove Pulse under Connected apps in Xero.
  await db.execute(sql`DELETE FROM xero_connections WHERE farm_id = ${farmId}`);
}

async function accessToken(farmId: string): Promise<{ token: string; tenantId: string }> {
  const c = await connection(farmId);
  if (!c) throw new MapError('Connect Xero first', 409);
  let t = unseal<Tokens>(c.tokens);
  if (t.expires_at - Date.now() < 60_000) {
    try {
      const fresh = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
      t = { access_token: fresh.access_token, refresh_token: fresh.refresh_token || t.refresh_token, expires_at: fresh.expires_at };
      await db.execute(sql`UPDATE xero_connections SET tokens = ${seal(t)}, refreshed_at = now() WHERE farm_id = ${farmId}`);
    } catch {
      throw new MapError('The Xero link has run out (it lasts 60 days without use). Connect Xero again.', 409);
    }
  }
  return { token: t.access_token, tenantId: c.tenantId };
}

async function xero(farmId: string, method: string, path: string, body?: unknown) {
  const { token, tenantId } = await accessToken(farmId);
  const res = await fetch(`${API}/api.xro/2.0/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'xero-tenant-id': tenantId, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = json?.Elements?.[0]?.ValidationErrors?.map((e: any) => e.Message).join('; ') || json?.Message || json?.Detail || res.statusText;
    throw new MapError(`Xero said: ${detail}`, res.status === 401 || res.status === 403 ? 409 : 502);
  }
  return json;
}

/** The organisation's active expense accounts, to pick which one the bills go to */
export async function expenseAccounts(farmId: string) {
  const json = await xero(farmId, 'GET', 'Accounts');
  return ((json.Accounts ?? []) as any[])
    .filter(a => a.Class === 'EXPENSE' && a.Status === 'ACTIVE' && a.Code)
    .map(a => ({ code: String(a.Code), name: String(a.Name) }))
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
}

/** Expenses not yet sent (or all, for the CSV) in a date range */
export async function expenseList(farmId: string, from: string, to: string, unsentOnly = true) {
  return rowsOf(await db.execute(sql`
    SELECT id, date::text AS date, category, description, amount::float AS amount, vendor, invoice_number AS "invoiceNumber",
           xero_invoice_id AS "xeroInvoiceId", xero_sent_at AS "xeroSentAt"
    FROM expenses
    WHERE farm_id = ${farmId} AND date BETWEEN ${from}::date AND ${to}::date ${unsentOnly ? sql`AND xero_invoice_id IS NULL` : sql``}
    ORDER BY date, created_at`)) as any[];
}

const csvCell = (v: unknown) => {
  const s = v == null ? '' : String(v);
  // Keep spreadsheet programs from running a cell as a formula
  const safe = /^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export async function expensesCsv(farmId: string, from: string, to: string) {
  const rows = await expenseList(farmId, from, to, false);
  const head = ['Date', 'Supplier', 'Description', 'Category', 'Amount', 'Invoice number', 'Sent to Xero'];
  return [head, ...rows.map(r => [r.date, r.vendor, r.description, r.category, r.amount.toFixed(2), r.invoiceNumber, r.xeroSentAt ? 'yes' : ''])]
    .map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

async function contactId(farmId: string, name: string, cache: Map<string, string>) {
  const k = name.toLowerCase();
  if (cache.has(k)) return cache.get(k)!;
  const found = await xero(farmId, 'GET', `Contacts?searchTerm=${encodeURIComponent(name)}`);
  const match = ((found.Contacts ?? []) as any[]).find(c => String(c.Name ?? '').trim().toLowerCase() === k);
  let id = match?.ContactID as string | undefined;
  if (!id) {
    const made = await xero(farmId, 'POST', 'Contacts', { Contacts: [{ Name: name }] });
    id = made.Contacts?.[0]?.ContactID;
  }
  if (!id) throw new MapError(`Xero didn't return a contact for ${name}`, 502);
  cache.set(k, id);
  return id;
}

export const AMOUNT_TYPES = ['Inclusive', 'Exclusive', 'NoTax'] as const;

/**
 * Send expenses as draft bills, one per expense, all to one expense account. The supplier becomes
 * the bill's contact (found by name, else added); expenses with no supplier go to a contact called
 * "Farm expenses (from Pulse)". Each sent expense keeps its Xero bill id, so it's never sent twice.
 */
export async function sendExpenses(farmId: string, input: { expenseIds: string[]; accountCode: string; amountType: typeof AMOUNT_TYPES[number] }) {
  if (!Array.isArray(input.expenseIds) || input.expenseIds.length === 0) throw new MapError('Pick the expenses to send');
  if (input.expenseIds.length > 200) throw new MapError('At most 200 expenses at a time');
  if (!input.accountCode) throw new MapError('Pick the Xero account the bills go to');
  if (!AMOUNT_TYPES.includes(input.amountType)) throw new MapError('Say whether the amounts include GST');
  const rows = rowsOf(await db.execute(sql`
    SELECT id, date::text AS date, description, amount::float AS amount, vendor, invoice_number AS "invoiceNumber", category
    FROM expenses WHERE farm_id = ${farmId} AND xero_invoice_id IS NULL
      AND id IN (${sql.join(input.expenseIds.map(id => sql`${id}::uuid`), sql`, `)})
    ORDER BY date`)) as any[];
  const contacts = new Map<string, string>();
  let sent = 0;
  const failed: { id: string; reason: string }[] = [];
  for (const e of rows) {
    try {
      const contact = await contactId(farmId, (e.vendor ?? '').trim().replace(/\s+/g, ' ').replace(/[<>]/g, '').slice(0, 255) || 'Farm expenses (from Pulse)', contacts);
      const json = await xero(farmId, 'POST', 'Invoices', {
        Invoices: [{
          Type: 'ACCPAY', Status: 'DRAFT', Contact: { ContactID: contact }, Date: e.date, DueDate: e.date,
          InvoiceNumber: e.invoiceNumber || undefined, Reference: `Pulse: ${e.category}`.slice(0, 255),
          LineAmountTypes: input.amountType,
          LineItems: [{ Description: String(e.description || e.category).slice(0, 4000), Quantity: 1, UnitAmount: e.amount, AccountCode: input.accountCode }],
        }],
      });
      const billId = json.Invoices?.[0]?.InvoiceID;
      if (!billId) throw new Error('no bill id returned');
      await db.execute(sql`UPDATE expenses SET xero_invoice_id = ${billId}, xero_sent_at = now(), updated_at = now() WHERE id = ${e.id}`);
      sent++;
    } catch (error: any) {
      failed.push({ id: e.id, reason: error?.message ?? 'not sent' });
      if (error instanceof MapError && error.status === 409) break; // the link has run out: stop
    }
  }
  return { sent, failed, alreadySent: input.expenseIds.length - rows.length };
}

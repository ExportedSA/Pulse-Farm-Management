// Contractor pre-qualification (build guide P1).
//
// - The farm sets what each kind of contractor must give: documents (insurance, H&S policy,
//   certificates...) and questions. A requirement with no service type applies to every kind.
// - The contractor fills the form in themselves from an emailed link. Only the link's SHA-256 is
//   kept; a new link replaces the old one. What they send waits for the owner's approval.
// - Only an approved contractor whose documents are all current can be given jobs or check in (S4).
//   `eligibility` gives the reasons when they can't.
// - Expiry reminders go to the contractor, 30 days before a document expires and on the day,
//   each with a fresh link to send the new one.
import { sql } from 'drizzle-orm';
import { db, systemDb, withFarmDb } from '../db';
import { MapError, rowsOf, uuidArray } from './farm-map';
import { appUrl, emailHtml, hashSecret, newSecret } from './accounts';
import { listFarmUserIds } from './farms';
import { notifyUsers } from './notifications';
import { emailService } from '../services/email-service';
import { saveUpload, type UploadedFile } from '../services/fileStorage';
import logger from '../config/logger';

export const LINK_DAYS = 14;
export const REMINDER_DAYS = 30;

export const DOCUMENT_TYPES = [
  { value: 'insurance', label: 'Insurance' },
  { value: 'hs_policy', label: 'Health and safety policy' },
  { value: 'certificate', label: 'Certificate or licence' },
  { value: 'other', label: 'Other document' },
] as const;

export interface Requirement {
  id: string;
  serviceType: string | null;
  kind: 'document' | 'question';
  label: string;
  documentType: string | null;
  hasExpiry: boolean;
  required: boolean;
  sort: number;
}

const nzToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date());
const day = (d: unknown) => (d == null ? null : String(d instanceof Date ? d.toISOString() : d).slice(0, 10));
const words = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

// ---- What the farm asks for ----

const REQ_COLS = sql`id, service_type AS "serviceType", kind, label, document_type AS "documentType", has_expiry AS "hasExpiry", required, sort`;

/** The farm's requirements; with a service type, only those that apply to it */
export async function listRequirements(farmId: string, serviceType?: string | null): Promise<Requirement[]> {
  const all = serviceType === undefined;
  return rowsOf(await db.execute(sql`
    SELECT ${REQ_COLS} FROM contractor_requirements
    WHERE farm_id = ${farmId} AND archived_at IS NULL
      AND (${all} OR service_type IS NULL OR service_type = ${serviceType ?? null})
    ORDER BY kind, sort, label`)) as Requirement[];
}

export async function saveRequirement(farmId: string, input: {
  id?: string; serviceType?: string | null; kind: 'document' | 'question'; label: string;
  documentType?: string | null; hasExpiry?: boolean; required?: boolean; sort?: number;
}): Promise<Requirement> {
  const label = input.label.trim();
  if (!label) throw new MapError('Give the requirement a name');
  const documentType = input.kind === 'document' ? (input.documentType || 'other') : null;
  const hasExpiry = input.kind === 'document' ? input.hasExpiry ?? true : false;
  const values = sql`${input.serviceType || null}, ${input.kind}, ${label}, ${documentType}, ${hasExpiry}, ${input.required ?? true}, ${input.sort ?? 0}`;
  const [row] = input.id
    ? rowsOf(await db.execute(sql`
        UPDATE contractor_requirements SET (service_type, kind, label, document_type, has_expiry, required, sort) = (${values})
        WHERE id = ${input.id} AND farm_id = ${farmId} AND archived_at IS NULL RETURNING ${REQ_COLS}`))
    : rowsOf(await db.execute(sql`
        INSERT INTO contractor_requirements (farm_id, service_type, kind, label, document_type, has_expiry, required, sort)
        VALUES (${farmId}, ${values}) RETURNING ${REQ_COLS}`));
  if (!row) throw new MapError('Requirement not found', 404);
  return row as Requirement;
}

export async function archiveRequirement(farmId: string, id: string) {
  const rows = rowsOf(await db.execute(sql`
    UPDATE contractor_requirements SET archived_at = now() WHERE id = ${id} AND farm_id = ${farmId} AND archived_at IS NULL RETURNING id`));
  if (!rows.length) throw new MapError('Requirement not found', 404);
}

// ---- Can they work here? ----

export interface Eligibility { eligible: boolean; reasons: string[] }

/**
 * Whether the contractor can be given jobs or check in, and why not. `ignoreStatus` checks only
 * their documents and answers (used before approving them).
 */
export async function eligibility(farmId: string, contractorId: string, opts: { ignoreStatus?: boolean } = {}): Promise<Eligibility> {
  const [c] = rowsOf(await db.execute(sql`
    SELECT id, company_name AS "companyName", service_type AS "serviceType", is_active AS "isActive",
      pre_qualification_status AS status, pre_qualification_expiry_date AS "prequalExpiry",
      insurance_expiry_date AS "insuranceExpiry", prequal_answers AS answers
    FROM contractors WHERE id = ${contractorId} AND farm_id = ${farmId}`)) as any[];
  if (!c) throw new MapError('Contractor not found', 404);
  const today = nzToday();
  const reasons: string[] = [];
  if (!c.isActive) reasons.push('They are marked inactive');
  if (!opts.ignoreStatus) {
    if (c.status !== 'approved') {
      reasons.push(c.status === 'submitted' ? 'Their pre-qualification is waiting for your approval'
        : c.status === 'rejected' ? 'Their pre-qualification was rejected' : 'They are not pre-qualified yet');
    } else if (day(c.prequalExpiry) && day(c.prequalExpiry)! < today) {
      reasons.push(`Their pre-qualification expired on ${words(day(c.prequalExpiry)!)}`);
    }
  }
  if (day(c.insuranceExpiry) && day(c.insuranceExpiry)! < today) reasons.push(`Their insurance expired on ${words(day(c.insuranceExpiry)!)}`);

  const requirements = await listRequirements(farmId, c.serviceType ?? null);
  // The newest document for each requirement (or, for documents added by hand, each type)
  const docs = rowsOf(await db.execute(sql`
    SELECT DISTINCT ON (COALESCE(requirement_id::text, document_type)) requirement_id AS "requirementId",
      document_type AS "documentType", document_name AS "documentName", expiry_date AS expiry
    FROM contractor_documents WHERE contractor_id = ${contractorId}
    ORDER BY COALESCE(requirement_id::text, document_type), created_at DESC`)) as any[];
  const answers = (c.answers ?? {}) as Record<string, string>;
  for (const r of requirements.filter(r => r.required)) {
    if (r.kind === 'question') {
      if (!answers[r.id]?.trim()) reasons.push(`No answer to "${r.label}"`);
    } else if (!docs.some(d => d.requirementId === r.id)) {
      reasons.push(`No ${r.label}`);
    }
  }
  for (const d of docs) {
    const expiry = day(d.expiry);
    if (expiry && expiry < today) {
      const label = requirements.find(r => r.id === d.requirementId)?.label ?? d.documentName;
      reasons.push(`${label} expired on ${words(expiry)}`);
    }
  }
  return { eligible: reasons.length === 0, reasons };
}

/** The contractor on the farm's list that a contractor sign-in belongs to: linked, or by email */
export async function contractorOfUser(farmId: string, userId: string): Promise<{ id: string; companyName: string } | undefined> {
  const [row] = rowsOf(await db.execute(sql`
    SELECT c.id, c.company_name AS "companyName" FROM contractors c, users u
    WHERE u.id = ${userId} AND c.farm_id = ${farmId} AND c.is_active
      AND (c.user_id = u.id OR (c.user_id IS NULL AND u.email IS NOT NULL AND lower(c.email) = lower(u.email)))
    ORDER BY (c.user_id = u.id) DESC, c.created_at LIMIT 1`)) as any[];
  return row;
}

/**
 * Refuses to give a job to a contractor (farm role "contractor") who isn't pre-qualified with
 * current documents, saying who and why.
 */
export async function assertContractorsMayWork(farmId: string, userIds: string[]) {
  if (!userIds.length) return;
  const people = rowsOf(await db.execute(sql`
    SELECT u.id, u.name FROM farm_members m JOIN users u ON u.id = m.user_id
    WHERE m.farm_id = ${farmId} AND m.role = 'contractor' AND m.user_id = ANY(${uuidArray(userIds)})`)) as any[];
  const problems: string[] = [];
  for (const p of people) {
    const contractor = await contractorOfUser(farmId, p.id);
    if (!contractor) {
      problems.push(`${p.name} isn't linked to a contractor on your contractor list`);
      continue;
    }
    const e = await eligibility(farmId, contractor.id);
    if (!e.eligible) problems.push(`${p.name} (${contractor.companyName}) can't be given jobs: ${e.reasons.join('; ')}`);
  }
  if (problems.length) throw new MapError(problems.join('. '), 409);
}

// ---- Approval ----

export async function approve(farmId: string, contractorId: string) {
  const e = await eligibility(farmId, contractorId, { ignoreStatus: true });
  if (!e.eligible) throw new MapError(`Can't approve yet: ${e.reasons.join('; ')}`, 409);
  const expiry = new Date();
  expiry.setFullYear(expiry.getFullYear() + 1); // as before: approval lasts a year
  const [row] = rowsOf(await db.execute(sql`
    UPDATE contractors SET pre_qualification_status = 'approved', pre_qualification_date = ${nzToday()}::date,
      pre_qualification_expiry_date = ${expiry.toISOString().slice(0, 10)}::date, updated_at = now()
    WHERE id = ${contractorId} AND farm_id = ${farmId}
    RETURNING id, pre_qualification_status AS "preQualificationStatus", pre_qualification_date AS "preQualificationDate",
      pre_qualification_expiry_date AS "preQualificationExpiryDate"`));
  await db.execute(sql`UPDATE contractor_documents SET is_verified = true, verified_at = now(), updated_at = now()
    WHERE contractor_id = ${contractorId} AND from_contractor AND NOT COALESCE(is_verified, false)`);
  return row;
}

// ---- The emailed form ----

async function farmName(farmId: string) {
  const [f] = rowsOf(await systemDb.execute(sql`SELECT name FROM farms WHERE id = ${farmId}`)) as any[];
  return (f?.name as string) ?? 'the farm';
}

/** A new link for the contractor's form (the old one stops working) */
async function newLink(farmId: string, contractorId: string): Promise<string> {
  const { token, hash } = newSecret();
  await withFarmDb(farmId, () => db.execute(sql`
    UPDATE contractors SET prequal_token_hash = ${hash}, prequal_link_sent_at = now(),
      prequal_link_expires_at = now() + make_interval(days => ${LINK_DAYS}), updated_at = now()
    WHERE id = ${contractorId} AND farm_id = ${farmId}`));
  return `${appUrl()}/contractor-form/${token}`;
}

/** Email the contractor a link to fill in their pre-qualification. Returns the link too. */
export async function sendFormLink(farmId: string, contractorId: string, senderName?: string) {
  const [c] = rowsOf(await db.execute(sql`
    SELECT company_name AS "companyName", contact_name AS "contactName", email FROM contractors
    WHERE id = ${contractorId} AND farm_id = ${farmId}`)) as any[];
  if (!c) throw new MapError('Contractor not found', 404);
  if (!c.email) throw new MapError('Add the contractor\'s email address first');
  const url = await newLink(farmId, contractorId);
  const farm = await farmName(farmId);
  const lines = [
    `${senderName ?? farm} asks ${c.companyName} to pre-qualify to work at ${farm}.`,
    `Fill in the form and upload the documents it asks for. The link works for ${LINK_DAYS} days; the farm checks what you send before approving it.`,
  ];
  const sent = await emailService.sendEmail({
    to: c.email,
    subject: `Pre-qualify to work at ${farm}`,
    html: emailHtml(`Pre-qualify to work at ${farm}`, lines, { label: 'Fill in the form', url }, 'Sent by Pulse for the farm.'),
    text: `${lines.join('\n\n')}\n\n${url}`,
  });
  return { url, emailSent: sent.success, emailError: sent.success ? undefined : sent.error };
}

async function byToken(token: string) {
  const [c] = rowsOf(await systemDb.execute(sql`
    SELECT id, farm_id AS "farmId", COALESCE(prequal_link_expires_at > now()::timestamp, false) AS live FROM contractors
    WHERE prequal_token_hash = ${hashSecret(token)} AND is_active`)) as any[];
  if (!c) throw new MapError("This link isn't valid. Ask the farm for a new one.", 404);
  if (!c.live) {
    throw new MapError('This link has expired. Ask the farm for a new one.', 410);
  }
  return c as { id: string; farmId: string };
}

/** What the form shows: the farm, the contractor's details, what's asked and what they've sent */
export async function formFor(token: string) {
  const { id, farmId } = await byToken(token);
  return withFarmDb(farmId, async () => {
    const [c] = rowsOf(await db.execute(sql`
      SELECT company_name AS "companyName", contact_name AS "contactName", email, phone, address,
        service_type AS "serviceType", tax_number AS "taxNumber", pre_qualification_status AS status,
        prequal_submitted_at AS "submittedAt", prequal_answers AS answers
      FROM contractors WHERE id = ${id}`)) as any[];
    const requirements = await listRequirements(farmId, c.serviceType ?? null);
    const documents = rowsOf(await db.execute(sql`
      SELECT DISTINCT ON (requirement_id) requirement_id AS "requirementId", document_name AS "documentName",
        expiry_date AS "expiryDate", is_verified AS verified, created_at AS "sentAt"
      FROM contractor_documents WHERE contractor_id = ${id} AND requirement_id IS NOT NULL
      ORDER BY requirement_id, created_at DESC`)) as any[];
    return {
      farmName: await farmName(farmId),
      contractor: { ...c, answers: c.answers ?? {} },
      requirements,
      documents: documents.map(d => ({ ...d, expiryDate: day(d.expiryDate) })),
    };
  });
}

export interface FormInput {
  contactName?: string;
  phone?: string;
  address?: string;
  taxNumber?: string;
  answers: Record<string, string>;
  expiry: Record<string, string>;            // requirementId -> YYYY-MM-DD
  files: Record<string, UploadedFile>;       // requirementId -> the uploaded document
}

/** The contractor sends the form: details, answers and documents, for the farm to approve */
export async function submitForm(token: string, input: FormInput) {
  const { id, farmId } = await byToken(token);
  return withFarmDb(farmId, async () => {
    const [c] = rowsOf(await db.execute(sql`
      SELECT company_name AS "companyName", service_type AS "serviceType", pre_qualification_status AS status, prequal_answers AS answers
      FROM contractors WHERE id = ${id}`)) as any[];
    const requirements = await listRequirements(farmId, c.serviceType ?? null);
    const have = new Set((rowsOf(await db.execute(sql`
      SELECT DISTINCT requirement_id AS r FROM contractor_documents WHERE contractor_id = ${id} AND requirement_id IS NOT NULL`)) as any[]).map(r => r.r));
    const today = nzToday();
    const problems: string[] = [];
    const answers: Record<string, string> = { ...(c.answers ?? {}) };
    for (const r of requirements) {
      if (r.kind === 'question') {
        const a = (input.answers[r.id] ?? '').trim().slice(0, 2000);
        if (a) answers[r.id] = a;
        else if (r.required && !answers[r.id]) problems.push(`Answer "${r.label}"`);
      } else {
        const file = input.files[r.id];
        if (!file) {
          if (r.required && !have.has(r.id)) problems.push(`Upload your ${r.label}`);
          continue;
        }
        const expiry = input.expiry[r.id];
        if (r.hasExpiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry ?? '')) problems.push(`Give the expiry date of your ${r.label}`);
        else if (r.hasExpiry && expiry < today) problems.push(`Your ${r.label} has already expired: upload the current one`);
      }
    }
    if (problems.length) throw new MapError(problems.join('. '));

    for (const r of requirements.filter(r => r.kind === 'document' && input.files[r.id])) {
      const { url } = await saveUpload(farmId, 'attachments', input.files[r.id]);
      await db.execute(sql`
        INSERT INTO contractor_documents (contractor_id, requirement_id, document_type, document_name, document_url, expiry_date, from_contractor, is_verified)
        VALUES (${id}, ${r.id}, ${r.documentType ?? 'other'}, ${input.files[r.id].originalname.slice(0, 255) || r.label},
          ${url}, ${r.hasExpiry ? input.expiry[r.id] : null}::date, true, false)`);
    }
    const insurance = requirements.find(r => r.documentType === 'insurance' && input.files[r.id] && r.hasExpiry);
    await db.execute(sql`
      UPDATE contractors SET
        contact_name = COALESCE(NULLIF(${input.contactName?.trim() ?? ''}, ''), contact_name),
        phone = COALESCE(NULLIF(${input.phone?.trim() ?? ''}, ''), phone),
        address = COALESCE(NULLIF(${input.address?.trim() ?? ''}, ''), address),
        tax_number = COALESCE(NULLIF(${input.taxNumber?.trim() ?? ''}, ''), tax_number),
        insurance_expiry_date = COALESCE(${insurance ? input.expiry[insurance.id] : null}::date, insurance_expiry_date),
        prequal_answers = ${JSON.stringify(answers)}::jsonb, prequal_submitted_at = now(),
        -- An approved contractor sending a renewed document stays approved
        pre_qualification_status = CASE WHEN pre_qualification_status = 'approved' THEN 'approved' ELSE 'submitted' END,
        updated_at = now()
      WHERE id = ${id}`);
    const managers = await listFarmUserIds(farmId, ['owner', 'manager']);
    await notifyUsers(managers, {
      farmId, type: 'contractor_prequal', title: `${c.companyName} sent their pre-qualification`,
      message: c.status === 'approved' ? 'They sent updated documents.' : 'Check their documents and approve them.',
      link: '/app/operations/contractors', priority: 'normal', metadata: { contractorId: id },
    }).catch(err => logger.error({ err }, 'Could not notify about a contractor form'));
    return { ok: true, status: c.status === 'approved' ? 'approved' : 'submitted' };
  });
}

// ---- Expiry reminders, to the contractor ----

let lastReminderRun = 0;

/** Emails each contractor whose document expires within 30 days, or today/has expired; once each */
export async function runContractorExpiryReminders(force = false) {
  if (!force && Date.now() - lastReminderRun < 60 * 60_000) return 0;
  lastReminderRun = Date.now();
  const today = nzToday();
  const due = rowsOf(await systemDb.execute(sql`
    SELECT d.id, d.farm_id AS "farmId", d.contractor_id AS "contractorId", d.document_name AS "documentName",
      d.expiry_date AS expiry, d.reminders_sent AS sent, r.label, c.company_name AS "companyName", c.email
    FROM (
      SELECT DISTINCT ON (contractor_id, COALESCE(requirement_id::text, document_type)) *
      FROM contractor_documents WHERE expiry_date IS NOT NULL
      ORDER BY contractor_id, COALESCE(requirement_id::text, document_type), created_at DESC
    ) d
    JOIN contractors c ON c.id = d.contractor_id AND c.is_active AND c.email IS NOT NULL AND c.email <> ''
    LEFT JOIN contractor_requirements r ON r.id = d.requirement_id
    WHERE d.expiry_date <= ${today}::date + ${REMINDER_DAYS}::int`)) as any[];
  let sent = 0;
  for (const d of due) {
    const expiry = day(d.expiry)!;
    const key = `${expiry}:${expiry <= today ? 0 : REMINDER_DAYS}`;
    if ((d.sent ?? []).includes(key)) continue;
    try {
      const url = await newLink(d.farmId, d.contractorId);
      const farm = await farmName(d.farmId);
      const what = d.label ?? d.documentName;
      const heading = expiry <= today ? `Your ${what} has expired` : `Your ${what} expires on ${words(expiry)}`;
      const lines = [
        `${heading}. ${farm} needs a current one before ${d.companyName} can be given jobs or check in there.`,
        `Upload the new one with this link (it works for ${LINK_DAYS} days).`,
      ];
      const result = await emailService.sendEmail({
        to: d.email, subject: `${heading}: ${farm}`,
        html: emailHtml(heading, lines, { label: 'Upload the new document', url }, 'Sent by Pulse for the farm.'),
        text: `${lines.join('\n\n')}\n\n${url}`,
      });
      if (!result.success) {
        logger.warn({ contractorId: d.contractorId, error: result.error }, 'Contractor expiry reminder not sent');
        continue;
      }
      await withFarmDb(d.farmId, () => db.execute(sql`
        UPDATE contractor_documents SET reminders_sent = reminders_sent || ${JSON.stringify([key])}::jsonb WHERE id = ${d.id}`));
      sent++;
    } catch (err) {
      logger.error({ err, contractorId: d.contractorId }, 'Contractor expiry reminder failed');
    }
  }
  return sent;
}

import { getConnection, query } from '../db';
import { defaultEventPage, eventPublicSlug, validateEventPage } from '../config/eventPage';
import { AuthUser } from './authMiddleware';
import { AuditLogEntry, logSecurityEvent } from './auditLogService';
import { eventEnvironment, resolveEventFeatures } from './eventFeatureService';
import { validateEventPageMedia } from './eventPageMedia';

export class EventPageError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const json = (v: any) => typeof v === 'string' ? JSON.parse(v) : v;
const publicOrigin = () => {
  const raw = process.env.EVENT_PUBLIC_ORIGIN || 'https://faithhubs.com';
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/') throw new Error('EVENT_PUBLIC_ORIGIN_INVALID');
  return url.origin;
};
export function ownsEventPageImage(url: string, org: string, eventId: string): boolean {
  try {
    const u = new URL(url);
    const bucket = process.env.S3_MEDIA_BUCKET || 'faith-hub-media-bucket-rafaelsena';
    const hosts = new Set([`${bucket}.s3.${process.env.AWS_REGION || 'us-east-2'}.amazonaws.com`, `${bucket}.s3.amazonaws.com`]);
    if (process.env.EVENT_MEDIA_CDN_HOST) hosts.add(process.env.EVENT_MEDIA_CDN_HOST);
    const parts = decodeURIComponent(u.pathname).split('/').filter(Boolean);
    return u.protocol === 'https:' && !u.search && !u.hash && !u.username && !u.password && !u.port
      && hosts.has(u.hostname) && parts[0] === org && parts[1] === 'events' && parts[2] === eventId
      && parts.length === 4 && /\.(?:jpe?g|png|webp|gif)$/i.test(parts[3]) && !parts.some(p => p === '.' || p === '..' || p.includes('\\'));
  } catch { return false; }
}
export async function authorizedPageEvent(org: string, id: string, user: AuthUser) {
  const { rows } = await query('SELECT * FROM events WHERE organization_id = ? AND id = ? LIMIT 1', [org, id]);
  if (!rows.length) throw new EventPageError(404, 'Evento não encontrado.');
  const e = rows[0];
  if (e.campus_id && !user.isSuperAdmin && !user.campusIds.includes('all') && !user.campusIds.includes(e.campus_id)) throw new EventPageError(403, 'Sem acesso a esta unidade.');
  return e;
}
async function requirePageFeature(org: string, eventData: any, editing = false) {
  const resolved = await resolveEventFeatures(org, eventData.campus_id);
  if (!resolved.flags['events.module_enabled'] || !resolved.flags['events.public_pages'] || (editing && !resolved.flags['events.page_builder'])) throw new EventPageError(403, 'Página pública indisponível nesta igreja.');
  return resolved;
}
function pageDto(org: string, eventData: any, row: any, churchSlug: string) {
  const slug = row?.slug || eventPublicSlug(eventData.title, eventData.id);
  return {
    organization_id: org, event_id: eventData.id, slug,
    revision: Number(row?.revision || 0), published_revision: Number(row?.published_revision || 0),
    document: row?.draft_json ? json(row.draft_json) : defaultEventPage(eventData),
    published_document: row?.published_json ? json(row.published_json) : null,
    public_url: churchSlug ? `${publicOrigin()}/e/${encodeURIComponent(churchSlug)}/${encodeURIComponent(slug)}` : null,
    published_at: row?.published_at || null,
  };
}
export async function editorEventPage(org: string, id: string, user: AuthUser) {
  const e = await authorizedPageEvent(org, id, user);
  await requirePageFeature(org, e);
  const [{ rows }, { rows: organizations }] = await Promise.all([
    query('SELECT * FROM event_pages WHERE organization_id = ? AND environment = ? AND event_id = ?', [org, eventEnvironment(), id]),
    query('SELECT slug FROM organizations WHERE id = ?', [org]),
  ]);
  return { data: pageDto(org, e, rows[0], organizations[0]?.slug || '') };
}
export async function eventPageHistory(org: string, id: string, user: AuthUser) {
  const e = await authorizedPageEvent(org, id, user);
  await requirePageFeature(org, e);
  const { rows } = await query('SELECT revision, action, created_at FROM event_page_versions WHERE organization_id = ? AND environment = ? AND event_id = ? ORDER BY revision DESC LIMIT 50', [org, eventEnvironment(), id]);
  return { data: rows };
}
export async function changeEventPage(org: string, id: string, action: 'draft' | 'publish' | 'unpublish' | 'restore', body: any, audit: AuditLogEntry & { user: AuthUser }) {
  const e = await authorizedPageEvent(org, id, audit.user);
  const features = await requirePageFeature(org, e, action === 'draft' || action === 'restore');
  if (!Number.isSafeInteger(body.expected_revision) || body.expected_revision < 0) throw new EventPageError(400, 'Informe a revisão esperada.');
  const environment = eventEnvironment();
  if (action === 'publish') {
    const { rows } = await query('SELECT revision,draft_json FROM event_pages WHERE organization_id = ? AND environment = ? AND event_id = ?', [org, environment, id]);
    if (Number(rows[0]?.revision || 0) !== body.expected_revision) throw new EventPageError(409, 'Outra pessoa atualizou a página. Recarregue antes de publicar.');
    const document = validateEventPage(rows[0]?.draft_json ? json(rows[0].draft_json) : defaultEventPage(e), url => ownsEventPageImage(url, org, id));
    await validateEventPageMedia(document);
  }
  const connection = await getConnection();
  try {
    await connection.beginTransaction();
    // Event row serializes initial creation as well as simultaneous page edits.
    const [lockedEvents]: any = await connection.query('SELECT status, campus_id FROM events WHERE organization_id = ? AND id = ? FOR UPDATE', [org, id]);
    if (!lockedEvents.length || lockedEvents[0].campus_id !== e.campus_id) throw new EventPageError(409, 'O evento mudou. Atualize a tela.');
    const [pages]: any = await connection.query('SELECT * FROM event_pages WHERE organization_id = ? AND environment = ? AND event_id = ? FOR UPDATE', [org, environment, id]);
    const current = pages[0];
    if (Number(current?.revision || 0) !== body.expected_revision) throw new EventPageError(409, 'Outra pessoa atualizou a página. Recarregue antes de salvar.');
    let draft = current?.draft_json ? json(current.draft_json) : defaultEventPage(e);
    const previousDraft = draft;
    if (action === 'draft') draft = validateEventPage(body.document, url => ownsEventPageImage(url, org, id));
    if (action === 'restore') {
      if (!Number.isSafeInteger(body.revision) || body.revision < 1) throw new EventPageError(400, 'Revisão inválida.');
      const [versions]: any = await connection.query('SELECT document_json FROM event_page_versions WHERE organization_id = ? AND environment = ? AND event_id = ? AND revision = ?', [org, environment, id, body.revision]);
      if (!versions.length) throw new EventPageError(404, 'Revisão não encontrada.');
      draft = validateEventPage(json(versions[0].document_json), url => ownsEventPageImage(url, org, id));
    }
    if ((action === 'draft' || action === 'restore') && !features.flags['events.hero_carousel']) {
      const covers = (document: any) => JSON.stringify((document.blocks || []).filter((block: any) => block.type === 'hero' && block.content.images?.length).map((block: any) => [block.id, block.content.images]).sort((a: any, b: any) => a[0].localeCompare(b[0])));
      if (covers(previousDraft) !== covers(draft)) throw new EventPageError(403, 'A edição do carrossel de capa está desativada nesta igreja.');
    }
    if (action === 'publish') {
      if (lockedEvents[0].status !== 'PUBLISHED') throw new EventPageError(409, 'Publique o evento antes de publicar sua página.');
      draft = validateEventPage(draft, url => ownsEventPageImage(url, org, id));
    }
    const revision = Number(current?.revision || 0) + 1;
    const published = action === 'publish' ? draft : action === 'unpublish' ? null : current?.published_json ? json(current.published_json) : null;
    const publishedRevision = action === 'publish' ? revision : action === 'unpublish' ? 0 : Number(current?.published_revision || 0);
    const slug = current?.slug || eventPublicSlug(e.title, id);
    const publishedAt = action === 'publish' ? new Date() : action === 'unpublish' ? null : current?.published_at || null;
    await connection.query(`INSERT INTO event_pages(organization_id,environment,event_id,slug,revision,published_revision,draft_json,published_json,published_at,updated_by)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE revision=VALUES(revision),published_revision=VALUES(published_revision),draft_json=VALUES(draft_json),published_json=VALUES(published_json),published_at=VALUES(published_at),updated_by=VALUES(updated_by)`,
      [org, environment, id, slug, revision, publishedRevision, JSON.stringify(draft), published ? JSON.stringify(published) : null, publishedAt, audit.user.userId]);
    await connection.query('INSERT INTO event_page_versions(id,organization_id,environment,event_id,revision,action,document_json,created_by) VALUES(UUID(),?,?,?,?,?,?,?)', [org, environment, id, revision, action, JSON.stringify(draft), audit.user.userId]);
    await logSecurityEvent({ ...audit, action: `EVENT_PAGE_${action.toUpperCase()}`, resource: 'event_pages', resourceId: id, campusId: e.campus_id, details: { revision, published_revision: publishedRevision }, strict: true, executor: (sql, params) => connection.query(sql, params) });
    await connection.commit();
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
  return editorEventPage(org, id, audit.user);
}
function safeImage(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password ? value : null; } catch { return null; }
}
export async function publishedEventPage(churchSlug: string, slug: string) {
  // Public bootstrap resolves one unique church slug, then all reads are tenant-scoped.
  const { rows: organizations } = await query('SELECT id, name, slug FROM organizations WHERE slug = ? LIMIT 1', [churchSlug]);
  if (!organizations.length) throw new EventPageError(404, 'Página não encontrada.');
  const org = organizations[0];
  const { rows } = await query(`SELECT p.*, e.title,e.description,e.start_date,e.end_date,e.location,e.image_url,e.video_url,e.status,e.campus_id,e.caravan_enabled,e.sales_timezone
    FROM event_pages p INNER JOIN events e ON e.id COLLATE utf8mb4_unicode_ci = p.event_id AND e.organization_id COLLATE utf8mb4_unicode_ci = p.organization_id
    WHERE p.organization_id = ? AND e.organization_id = ? AND p.environment = ? AND p.slug = ? AND p.published_json IS NOT NULL AND e.status = 'PUBLISHED' LIMIT 1`, [org.id, org.id, eventEnvironment(), slug]);
  if (!rows.length) throw new EventPageError(404, 'Página não encontrada.');
  const p = rows[0];
  const resolved = await resolveEventFeatures(org.id, p.campus_id);
  if (!resolved.flags['events.module_enabled'] || !resolved.flags['events.public_pages']) throw new EventPageError(404, 'Página não encontrada.');
  return { data: {
    organization_id: org.id, event_id: p.event_id, organization_name: org.name, organization_slug: org.slug,
    event: { id: p.event_id, title: p.title, description: p.description, start_date: p.start_date, end_date: p.end_date, location: p.location, image_url: safeImage(p.image_url), video_url: p.video_url, campus_id: p.campus_id, timezone: p.sales_timezone || 'America/Sao_Paulo' },
    document: validateEventPage(json(p.published_json), url => ownsEventPageImage(url, org.id, p.event_id)),
    revision: Number(p.published_revision), public_url: `${publicOrigin()}/e/${encodeURIComponent(org.slug)}/${encodeURIComponent(p.slug)}`,
    features: { hero_carousel: !!resolved.flags['events.hero_carousel'], checkout: !!resolved.flags['events.public_checkout'] && !!resolved.flags['events.commerce_v2'], caravans: !!Number(p.caravan_enabled) && !!resolved.flags['events.caravan_sales'] && !!resolved.flags['events.public_checkout'] && !!resolved.flags['events.commerce_v2'], caravan_individual_signup: !!Number(p.caravan_enabled) && !!resolved.flags['events.caravan_individual_signup'] && !!resolved.flags['events.caravan_sales'] && !!resolved.flags['events.public_checkout'] && !!resolved.flags['events.commerce_v2'] },
  } };
}

/** Existing buyers keep access when the page is unpublished or new sales are disabled. */
export async function eventPurchaseContext(churchSlug: string, slug: string, subject: string) {
  const { rows: organizations } = await query('SELECT id, name, slug FROM organizations WHERE slug = ? LIMIT 1', [churchSlug]);
  if (!organizations.length) throw new EventPageError(404, 'Compra não encontrada.');
  const org = organizations[0];
  const { rows } = await query(`SELECT p.event_id FROM event_pages p WHERE p.organization_id = ? AND p.environment = ? AND p.slug = ?
    AND (EXISTS(SELECT 1 FROM event_orders o LEFT JOIN event_order_items i ON i.order_id = o.id AND i.organization_id = o.organization_id
      WHERE o.organization_id = ? AND o.event_id = p.event_id AND (o.buyer_subject = ? OR i.holder_subject = ?))
      OR EXISTS(SELECT 1 FROM event_caravans c WHERE c.organization_id = ? AND c.event_id = p.event_id AND c.owner_subject = ?)) LIMIT 1`,
    [org.id, eventEnvironment(), slug, org.id, subject, subject, org.id, subject]);
  if (!rows.length) throw new EventPageError(404, 'Compra não encontrada.');
  return { data: { organization_id: org.id, event_id: rows[0].event_id, organization_name: org.name } };
}

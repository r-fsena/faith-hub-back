import { enforcePlanAccess } from '../services/planAccess';
import { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { v4 as uuidv4 } from 'uuid';
import { query, getConnection, apiResponse } from '../db';
import { AuthUser, requireAuth, enforceRole, enforceTenant, getAuthenticatedUser } from '../services/authMiddleware';
import { logSecurityEvent } from '../services/auditLogService';
import { resolveEventFeatures } from '../services/eventFeatureService';

const EVENT_ADMIN_ROLES = ['SUPERADMIN', 'PASTOR', 'ADMIN', 'LEADER'];
const EVENT_VIEW_ROLES = [...EVENT_ADMIN_ROLES, 'TREASURER'];
const canUseCampus = (user: AuthUser, campus: string | null) => user.isSuperAdmin || !campus || user.campusIds.includes('all') || user.campusIds.includes(campus);
const scopeOrg = (event: APIGatewayProxyEvent, body: any = {}) => body.organization_id || event.headers?.['x-organization-id'] || event.queryStringParameters?.organization_id;
async function features(org: string, campus: string | null) { return (await resolveEventFeatures(org, campus)).flags; }
const validCalendarDate = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === match[0];
};
const normalizedLot = (lot: any) => ({ ...lot, price: Number(lot.price), total_capacity: Number(lot.total_capacity), available_capacity: Number(lot.available_capacity) });
const normalizedEvent = (ev: any, lots: any[]) => ({ ...ev, type: Number(ev.type) || 0, is_featured: Boolean(ev.is_featured), show_as_popup: Boolean(ev.show_as_popup), notify_members: Boolean(ev.notify_members), lot_auto_transition: Boolean(Number(ev.lot_auto_transition)), caravan_enabled: Boolean(Number(ev.caravan_enabled)), lots: lots.map(normalizedLot) });

/** Dates in legacy DATETIME columns retain their original inclusive semantics until explicitly reviewed. */
export function validateLotSalesWindow(lot: any, commerce: boolean): { start: string | null; end: string | null; version: number } {
  const version = commerce && Number(lot.sales_window_version) === 2 ? 2 : 1;
  const parse = (value: unknown): string | null => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || !validCalendarDate(value)) throw Error('Data de venda inválida.');
    const clock = /[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(value);
    if (!clock || Number(clock[1]) > 23 || Number(clock[2]) > 59 || Number(clock[3] || 0) > 59) throw Error('Horário de venda inválido.');
    if (version === 2) {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw Error('Informe o fuso das novas datas de venda.');
      return new Date(value).toISOString().slice(0, 19).replace('T', ' ');
    }
    // No UTC conversion of historical values; millisecond/Z values returned by the old API are stripped, not shifted.
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z?$/.test(value)) throw Error('Data legada inválida.');
    const raw = value.replace('T', ' ').replace(/Z$/, '').split('.')[0];
    if (!Number.isFinite(Date.parse(raw.replace(' ', 'T') + 'Z'))) throw Error('Data de venda inválida.');
    return raw.length === 16 ? raw + ':00' : raw;
  };
  const start = parse(lot.sales_start_date), end = parse(lot.sales_end_date);
  if (start && end && (version === 2 ? start >= end : start > end)) throw Error('O encerramento deve ser posterior ao início de vendas.');
  return { start, end, version };
}

export const getEvents = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const planAccess = await enforcePlanAccess(event, 'events.module_enabled');
  if (planAccess) return planAccess;
  try {
    let user = await getAuthenticatedUser(event);
    if (event.queryStringParameters?.admin === 'true') {
      const auth = await requireAuth(event); if ('errorResponse' in auth) return auth.errorResponse;
      const role = enforceRole(auth.user, EVENT_VIEW_ROLES); if (!role.allowed) return role.errorResponse!;
      user = auth.user;
    }
    const requested = scopeOrg(event);
    const tenant = user ? enforceTenant(user, requested) : null;
    if (tenant && !tenant.allowed) return tenant.errorResponse!;
    const org = tenant?.effectiveOrgId || requested || 'org_default';
    const admin = event.queryStringParameters?.admin === 'true' && !!user && (user.isSuperAdmin || EVENT_VIEW_ROLES.includes(user.role));
    const campus = event.queryStringParameters?.campus_id;
    if (user && campus && campus !== 'all' && !canUseCampus(user, campus)) return apiResponse(403, { message: 'Sem acesso à unidade.' });
    let sql = 'SELECT * FROM events WHERE organization_id = ?';
    const params: any[] = [org];
    if (campus && campus !== 'all') { sql += ' AND (campus_id = ? OR campus_id IS NULL)'; params.push(campus); }
    if (admin && user && !user.isSuperAdmin && !user.campusIds.includes('all')) { sql += ' AND (campus_id IN (?) OR campus_id IS NULL)'; params.push(user.campusIds); }
    if (!admin) sql += " AND status = 'PUBLISHED'";
    const type = event.queryStringParameters?.type;
    if (type !== undefined && type !== '') { if (!['0', '1'].includes(type)) return apiResponse(400, { message: 'Tipo inválido.' }); sql += ' AND type = ?'; params.push(Number(type)); }
    sql += ' ORDER BY start_date ASC LIMIT 100';
    const { rows } = await query(sql, params);
    if (!rows.length) return apiResponse(200, { data: [] });
    const { rows: lots } = await query("SELECT l.*,DATE_FORMAT(l.sales_start_date,'%Y-%m-%d %H:%i:%s') AS sales_start_date,DATE_FORMAT(l.sales_end_date,'%Y-%m-%d %H:%i:%s') AS sales_end_date FROM event_lots l WHERE l.organization_id = ? AND l.event_id IN (?) ORDER BY l.price ASC", [org, rows.map((r: any) => r.id)]);
    return apiResponse(200, { data: rows.map((ev: any) => normalizedEvent(ev, lots.filter((lot: any) => lot.event_id === ev.id))) });
  } catch { return apiResponse(500, { message: 'Erro ao buscar eventos.' }); }
};

export const getEventById = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const planAccess = await enforcePlanAccess(event, 'events.module_enabled');
  if (planAccess) return planAccess;
  try {
    const id = event.pathParameters?.id;
    if (!id) return apiResponse(400, { message: 'ID obrigatório.' });
    const user = await getAuthenticatedUser(event);
    const tenant = user ? enforceTenant(user, scopeOrg(event)) : null;
    if (tenant && !tenant.allowed) return tenant.errorResponse!;
    const org = tenant?.effectiveOrgId || scopeOrg(event) || 'org_default';
    const editable = user && (user.isSuperAdmin || EVENT_VIEW_ROLES.includes(user.role));
    if (editable) {
      const auth = await requireAuth(event); if ('errorResponse' in auth) return auth.errorResponse;
      const role = enforceRole(auth.user, EVENT_VIEW_ROLES); if (!role.allowed) return role.errorResponse!;
    }
    const { rows } = await query("SELECT * FROM events WHERE organization_id = ? AND id = ? AND (? = 1 OR status = 'PUBLISHED') LIMIT 1", [org, id, editable ? 1 : 0]);
    if (!rows.length) return apiResponse(404, { message: 'Evento não encontrado.' });
    if (user && !canUseCampus(user, rows[0].campus_id)) return apiResponse(403, { message: 'Sem acesso à unidade.' });
    const { rows: lots } = await query("SELECT l.*,DATE_FORMAT(l.sales_start_date,'%Y-%m-%d %H:%i:%s') AS sales_start_date,DATE_FORMAT(l.sales_end_date,'%Y-%m-%d %H:%i:%s') AS sales_end_date FROM event_lots l WHERE l.organization_id = ? AND l.event_id = ? ORDER BY l.price ASC", [org, id]);
    return apiResponse(200, { data: normalizedEvent(rows[0], lots) });
  } catch { return apiResponse(500, { message: 'Erro ao buscar evento.' }); }
};

export const createOrUpdateEvent = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const planAccess = await enforcePlanAccess(event, 'events.module_enabled');
  if (planAccess) return planAccess;
  let connection: any;
  try {
    const auth = await requireAuth(event);
    if ('errorResponse' in auth) return auth.errorResponse;
    const role = enforceRole(auth.user, EVENT_ADMIN_ROLES);
    if (!role.allowed) return role.errorResponse!;
    const data = JSON.parse(event.body || '{}');
    const tenant = enforceTenant(auth.user, scopeOrg(event, data));
    if (!tenant.allowed) return tenant.errorResponse!;
    const org = tenant.effectiveOrgId;
    const id = data.id || uuidv4();
    if (typeof id !== 'string' || id.length > 64 || typeof data.title !== 'string' || !data.title.trim() || data.title.length > 255 || ![0, 1].includes(Number(data.type || 0)) || !['DRAFT', 'PUBLISHED', 'CANCELED', 'FINISHED'].includes(data.status || 'PUBLISHED')) return apiResponse(400, { message: 'Confira título, tipo e estado do evento.' });
    if (typeof data.start_date !== 'string' || typeof data.end_date !== 'string' || !validCalendarDate(data.start_date) || !validCalendarDate(data.end_date) || data.end_date.slice(0, 10) < data.start_date.slice(0, 10)) return apiResponse(400, { message: 'Confira as datas do evento.' });
    const campus = data.campus_id || 'campus_sede';
    if (!canUseCampus(auth.user, campus)) return apiResponse(403, { message: 'Sem acesso à unidade.' });
    const { rows: units } = await query('SELECT id FROM campuses WHERE organization_id = ? AND id = ?', [org, campus]);
    if (!units.length) return apiResponse(400, { message: 'Unidade inválida.' });
    const flags = await features(org, campus);
    const commerce = !!flags['events.commerce_v2'];
    if (!data.id && data.lot_auto_transition && !flags['events.lot_auto_transition']) return apiResponse(403, { message: 'Automação de lotes desativada.' });
    if (!data.id && data.caravan_enabled && !flags['events.caravan_sales']) return apiResponse(403, { message: 'Venda por caravana desativada.' });
    if (!commerce && (data.caravan_enabled || data.lot_auto_transition)) return apiResponse(403, { message: 'Nova jornada de Eventos desativada.' });
    const advanced = commerce ? {
      timezone: data.sales_timezone || 'America/Sao_Paulo', auto: data.lot_auto_transition ? 1 : 0, trigger: data.lot_auto_transition_trigger || 'BOTH',
      caravan: data.caravan_enabled ? 1 : 0, min: Number(data.caravan_min_size ?? 2), max: Number(data.caravan_max_size ?? 50), discount: Number(data.caravan_discount_bps ?? 0), maxBuyer: Number(data.caravan_max_per_buyer ?? 100), capacity: data.capacity === null || data.capacity === '' || data.capacity === undefined ? null : Number(data.capacity)
    } : null;
    if (advanced) {
      try { new Intl.DateTimeFormat('pt-BR', { timeZone: advanced.timezone }).format(); } catch { return apiResponse(400, { message: 'Fuso inválido.' }); }
      if (!['TIME', 'SOLD_OUT', 'BOTH'].includes(advanced.trigger) || !Number.isInteger(advanced.min) || advanced.min < 2 || !Number.isInteger(advanced.max) || advanced.max < advanced.min || advanced.max > 100 || !Number.isInteger(advanced.discount) || advanced.discount < 0 || advanced.discount > 10000 || !Number.isInteger(advanced.maxBuyer) || advanced.maxBuyer < advanced.max || advanced.maxBuyer > 1000000 || advanced.capacity !== null && (!Number.isInteger(advanced.capacity) || advanced.capacity < 0 || advanced.capacity > 1000000)) return apiResponse(400, { message: 'Confira limites e condições de venda.' });
    }
    if (data.lots !== undefined && (!Array.isArray(data.lots) || data.lots.length < 1 || data.lots.length > 200)) return apiResponse(400, { message: 'Informe de um a 200 lotes.' });
    let lots: any[] = data.lots || (data.id ? [] : [{ name: 'Lote Único', price: 0, total_capacity: 100 }]);
    try {
      lots = lots.map(lot => {
        if (!commerce && Number(lot.sales_window_version) === 2) throw Error('Recarregue o evento: a edição de janelas com fuso está desativada.');
        const capacity = Number(lot.total_capacity), price = Number(lot.price || 0);
        if (!Number.isInteger(capacity) || capacity < 0 || capacity > 1000000 || !Number.isFinite(price) || price < 0 || price > 9999999 || Math.round(price * 100) / 100 !== price || typeof lot.name !== 'string' || !lot.name.trim() || lot.name.length > 100) throw Error('Confira nome, preço e capacidade dos lotes.');
        if (commerce && ((lot.category_id !== null && lot.category_id !== undefined && (typeof lot.category_id !== 'string' || lot.category_id.length > 64)) || !Number.isInteger(Number(lot.sort_order || 0)) || Number(lot.sort_order || 0) < 0 || !['ACTIVE', 'PAUSED', 'ARCHIVED'].includes(lot.status || 'ACTIVE'))) throw Error('Categoria, sequência ou estado do lote inválido.');
        return { ...lot, price, total_capacity: capacity, window: validateLotSalesWindow(lot, commerce) };
      });
      const ids = lots.filter(l => l.id).map(l => l.id); if (ids.length !== new Set(ids).size) throw Error('Lote repetido no envio.');
    } catch (error) { return apiResponse(400, { message: (error as Error).message }); }
    connection = await getConnection();
    await connection.beginTransaction();
    if (data.id) {
      const [current]: any = await connection.query('SELECT * FROM events WHERE organization_id = ? AND id = ? FOR UPDATE', [org, id]);
      if (!current.length) { await connection.rollback(); return apiResponse(404, { message: 'Evento não encontrado.' }); }
      if (!canUseCampus(auth.user, current[0].campus_id)) { await connection.rollback(); return apiResponse(403, { message: 'Sem acesso à unidade original do evento.' }); }
      if (advanced) {
        const preserved: Record<string, string> = { sales_timezone: 'timezone', lot_auto_transition: 'auto', lot_auto_transition_trigger: 'trigger', caravan_enabled: 'caravan', caravan_min_size: 'min', caravan_max_size: 'max', caravan_discount_bps: 'discount', caravan_max_per_buyer: 'maxBuyer', capacity: 'capacity' };
        for (const [field, target] of Object.entries(preserved)) if (data[field] === undefined && current[0][field] !== undefined) (advanced as any)[target] = current[0][field];
        try { new Intl.DateTimeFormat('pt-BR', { timeZone: advanced.timezone }).format(); } catch { await connection.rollback(); return apiResponse(400, { message: 'Fuso inválido.' }); }
        if (!['TIME', 'SOLD_OUT', 'BOTH'].includes(advanced.trigger) || !Number.isInteger(Number(advanced.min)) || Number(advanced.min) < 2 || !Number.isInteger(Number(advanced.max)) || Number(advanced.max) < Number(advanced.min) || Number(advanced.max) > 100 || !Number.isInteger(Number(advanced.discount)) || Number(advanced.discount) < 0 || Number(advanced.discount) > 10000 || !Number.isInteger(Number(advanced.maxBuyer)) || Number(advanced.maxBuyer) < Number(advanced.max)) { await connection.rollback(); return apiResponse(400, { message: 'Confira limites e condições de venda.' }); }
        const before = current[0];
        const changed = (fields: string[]) => fields.some(field => data[field] !== undefined && String(data[field] === true ? 1 : data[field] === false ? 0 : data[field]) !== String(before[field] ?? ({ lot_auto_transition: 0, lot_auto_transition_trigger: 'BOTH', caravan_enabled: 0, caravan_min_size: 2, caravan_max_size: 50, caravan_discount_bps: 0, caravan_max_per_buyer: 100 } as any)[field]));
        if (!flags['events.lot_auto_transition'] && changed(['lot_auto_transition', 'lot_auto_transition_trigger']) && data.lot_auto_transition !== false) { await connection.rollback(); return apiResponse(403, { message: 'Automação de lotes desativada.' }); }
        if (!flags['events.caravan_sales'] && changed(['caravan_enabled', 'caravan_min_size', 'caravan_max_size', 'caravan_discount_bps', 'caravan_max_per_buyer']) && data.caravan_enabled !== false) { await connection.rollback(); return apiResponse(403, { message: 'Venda por caravana desativada.' }); }
      }
      if (advanced?.capacity !== null && advanced?.capacity !== undefined) {
        const [consumed]: any = await connection.query('SELECT COALESCE(SUM(total_capacity - available_capacity),0) AS consumed FROM event_lots WHERE organization_id = ? AND event_id = ?', [org, id]);
        if (advanced.capacity < Number(consumed[0]?.consumed || 0)) { await connection.rollback(); return apiResponse(409, { message: 'Capacidade global abaixo das vagas vendidas ou reservadas.' }); }
      }
      await connection.query('UPDATE events SET type=?,is_featured=?,show_as_popup=?,title=?,description=?,image_url=?,video_url=?,start_date=?,end_date=?,location=?,status=?,campus_id=?,notify_members=?,notification_sent_at=CASE WHEN ?=1 AND notification_sent_at IS NULL THEN NOW() ELSE notification_sent_at END WHERE organization_id = ? AND id = ?', [Number(data.type || 0), data.is_featured ? 1 : 0, data.show_as_popup ? 1 : 0, data.title.trim(), data.description || '', data.image_url || null, data.video_url || null, data.start_date, data.end_date, data.location || '', data.status || 'PUBLISHED', campus, data.notify_members ? 1 : 0, data.notify_members ? 1 : 0, org, id]);
    } else {
      await connection.query('INSERT INTO events (id,organization_id,campus_id,type,is_featured,show_as_popup,title,description,image_url,video_url,start_date,end_date,location,status,notify_members,notification_sent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ?=1 THEN NOW() ELSE NULL END)', [id, org, campus, Number(data.type || 0), data.is_featured ? 1 : 0, data.show_as_popup ? 1 : 0, data.title.trim(), data.description || '', data.image_url || null, data.video_url || null, data.start_date, data.end_date, data.location || '', data.status || 'PUBLISHED', data.notify_members ? 1 : 0, data.notify_members ? 1 : 0]);
    }
    if (advanced) await connection.query('UPDATE events SET sales_timezone=?,lot_auto_transition=?,lot_auto_transition_trigger=?,caravan_enabled=?,caravan_min_size=?,caravan_max_size=?,caravan_discount_bps=?,caravan_max_per_buyer=?,capacity=? WHERE organization_id = ? AND id = ?', [advanced.timezone, advanced.auto, advanced.trigger, advanced.caravan, advanced.min, advanced.max, advanced.discount, advanced.maxBuyer, advanced.capacity, org, id]);
    const changes: any[] = [];
    for (const lot of lots) {
      const lotId = lot.id || uuidv4();
      if (lot.id) {
        const [current]: any = await connection.query('SELECT * FROM event_lots WHERE organization_id = ? AND id = ? AND event_id = ? FOR UPDATE', [org, lot.id, id]);
        if (!current.length) { await connection.rollback(); return apiResponse(404, { message: 'Lote não encontrado neste evento.' }); }
        if (commerce) {
          for (const field of ['category_id', 'sort_order', 'status']) if (lot[field] === undefined) lot[field] = current[0][field];
          const currentVersion = Number(current[0].sales_window_version || 1);
          if (lot.sales_window_version === undefined) {
            if (currentVersion === 2 && (lot.sales_start_date !== undefined || lot.sales_end_date !== undefined)) { await connection.rollback(); return apiResponse(409, { message: 'Recarregue o evento para editar datas com fuso revisado.' }); }
            lot.window.version = currentVersion;
          } else if (currentVersion === 2 && lot.window.version !== 2) { await connection.rollback(); return apiResponse(409, { message: 'Uma janela revisada não pode voltar à interpretação legada.' }); }
        }
        const used = Number(current[0].total_capacity) - Number(current[0].available_capacity);
        if (lot.total_capacity < used) { await connection.rollback(); return apiResponse(409, { message: 'Capacidade abaixo das vagas vendidas ou reservadas.' }); }
        // Missing dates mean preserve, not erase, for older clients.
        const start = lot.sales_start_date === undefined ? current[0].sales_start_date : lot.window.start;
        const end = lot.sales_end_date === undefined ? current[0].sales_end_date : lot.window.end;
        await connection.query('UPDATE event_lots SET name=?,price=?,total_capacity=?,available_capacity=?,sales_start_date=?,sales_end_date=? WHERE organization_id = ? AND id = ? AND event_id = ?', [lot.name.trim(), lot.price, lot.total_capacity, lot.total_capacity - used, start, end, org, lotId, id]);
        changes.push({ id: lotId, before_capacity: current[0].total_capacity, capacity: lot.total_capacity, before_price: current[0].price, price: lot.price, before_sales_start_date: current[0].sales_start_date, before_sales_end_date: current[0].sales_end_date, sales_start_date: start, sales_end_date: end, category_id: commerce ? lot.category_id : undefined, sort_order: commerce ? lot.sort_order : undefined, status: commerce ? lot.status : undefined });
      } else {
        await connection.query('INSERT INTO event_lots (id,event_id,organization_id,name,price,total_capacity,available_capacity,sales_start_date,sales_end_date) VALUES (?,?,?,?,?,?,?,?,?)', [lotId, id, org, lot.name.trim(), lot.price, lot.total_capacity, lot.total_capacity, lot.window.start, lot.window.end]);
        changes.push({ id: lotId, capacity: lot.total_capacity, price: lot.price, sales_start_date: lot.window.start, sales_end_date: lot.window.end, category_id: commerce ? lot.category_id : undefined, sort_order: commerce ? lot.sort_order : undefined, status: commerce ? lot.status : undefined });
      }
      if (commerce) await connection.query('UPDATE event_lots SET category_id=?,sort_order=?,status=?,sales_window_version=? WHERE organization_id = ? AND event_id = ? AND id = ?', [lot.category_id || null, Number(lot.sort_order || 0), lot.status || 'ACTIVE', lot.window.version, org, id, lotId]);
      if (commerce && lot.reopen === true) {
        if (!lot.id || (lot.status || 'ACTIVE') !== 'ACTIVE') { await connection.rollback(); return apiResponse(400, { message: 'Somente um lote existente e ativo pode ser reaberto.' }); }
        const [reopened]: any = await connection.query("UPDATE event_lots SET auto_closed_at=NULL WHERE organization_id = ? AND event_id = ? AND id = ? AND status='ACTIVE' AND available_capacity>0 AND (sales_start_date IS NULL OR sales_start_date<=CASE WHEN sales_window_version=2 THEN UTC_TIMESTAMP() ELSE NOW() END) AND (sales_end_date IS NULL OR (sales_window_version=2 AND sales_end_date>UTC_TIMESTAMP()) OR (sales_window_version<>2 AND sales_end_date>=NOW()))", [org, id, lotId]);
        if (!reopened.affectedRows) { await connection.rollback(); return apiResponse(409, { message: 'Para reabrir, confira a janela de vendas e as vagas disponíveis.' }); }
        changes.push({ id: lotId, reopen: true, reason: 'Ação explícita do organizador para novas inscrições' });
      }
    }
    // Omitted lots are preserved. The UI archives explicitly; clients must not delete financial history.
    await logSecurityEvent({ organizationId: org, user: auth.user, action: data.id ? 'UPDATE_EVENT' : 'CREATE_EVENT', resource: 'events', resourceId: id, details: { title: data.title, lots: changes, commerce, sales: advanced }, event, strict: true, executor: (sql, params) => connection.query(sql, params) });
    await connection.commit();
    return apiResponse(data.id ? 200 : 201, { id, message: 'Evento salvo.' });
  } catch (error) {
    if (connection) await connection.rollback();
    return apiResponse(error instanceof SyntaxError ? 400 : 500, { message: error instanceof SyntaxError ? 'JSON inválido.' : 'Erro ao salvar evento.' });
  } finally { connection?.release(); }
};

/** Archiving is intentionally compatible with legacy schemas and preserves every order/ticket. */
export const deleteEvent = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  const planAccess = await enforcePlanAccess(event, 'events.module_enabled');
  if (planAccess) return planAccess;
  let connection: any;
  try {
    const auth = await requireAuth(event);
    if ('errorResponse' in auth) return auth.errorResponse;
    const role = enforceRole(auth.user, ['SUPERADMIN', 'PASTOR', 'ADMIN']);
    if (!role.allowed) return role.errorResponse!;
    const tenant = enforceTenant(auth.user, scopeOrg(event));
    if (!tenant.allowed) return tenant.errorResponse!;
    const id = event.pathParameters?.id;
    if (!id) return apiResponse(400, { message: 'ID obrigatório.' });
    connection = await getConnection(); await connection.beginTransaction();
    const [rows]: any = await connection.query('SELECT title,campus_id FROM events WHERE organization_id = ? AND id = ? FOR UPDATE', [tenant.effectiveOrgId, id]);
    if (!rows.length) { await connection.rollback(); return apiResponse(404, { message: 'Evento não encontrado.' }); }
    if (!canUseCampus(auth.user, rows[0].campus_id)) { await connection.rollback(); return apiResponse(403, { message: 'Sem acesso à unidade.' }); }
    // DRAFT is supported even by the original status enum. No hard deletes, no implicit refund.
    await connection.query("UPDATE events SET status = 'DRAFT' WHERE organization_id = ? AND id = ?", [tenant.effectiveOrgId, id]);
    await logSecurityEvent({ organizationId: tenant.effectiveOrgId, user: auth.user, action: 'ARCHIVE_EVENT', resource: 'events', resourceId: id, details: { title: rows[0].title, previous_visibility_removed: true }, event, strict: true, executor: (sql, params) => connection.query(sql, params) });
    await connection.commit();
    return apiResponse(200, { message: 'Evento retirado de publicação. Histórico e ingressos preservados.' });
  } catch { if (connection) await connection.rollback(); return apiResponse(500, { message: 'Erro ao arquivar evento.' }); }
  finally { connection?.release(); }
};

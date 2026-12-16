import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID, randomBytes } from 'node:crypto';

// Persistent localhost UX simulation. No environment files, database or cloud SDKs.
const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const ts = require('typescript');
const sharp = require('sharp');
function contract(name) {
  const filename = path.join(root, 'faith-hub-backend/src/config', name + '.ts');
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)(createRequire(filename), module, module.exports);
  return module.exports;
}
const { defaultEventPage, validateEventPage } = contract('eventPage');
const { allocateAmounts, lotOfferVersion } = contract('eventCommerce');
const ORG = 'org_preview', EVENT = 'event-preview', CAMPUS = 'campus_preview';
const CENTRAL = 'http://127.0.0.1:5203', API = CENTRAL + '/api';
const STUDIO = 'http://127.0.0.1:5204', PUBLIC = 'http://127.0.0.1:5206';
const PAGE = '/e/igreja-preview/encontro-preview';
const MEDIA = 'https://preview-media.faithhubs.test';
const origins = new Set([CENTRAL, STUDIO, PUBLIC, ...[5203,5204,5206].map(p => 'http://localhost:' + p)]);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clone = value => structuredClone(value);
const iso = value => new Date(value).toISOString();
const money = cents => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
let state;
const sampleCovers = new Map();
async function prepareSampleCovers() {
  for (const [i, colors] of [['#123c47','#177d79','#68c1a9'],['#302447','#685697','#c4a3d8'],['#47331d','#9b6f37','#e9be77']].entries()) {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='1600' height='900'><defs><linearGradient id='g' x2='1' y2='1'><stop stop-color='${colors[0]}'/><stop offset='1' stop-color='${colors[1]}'/></linearGradient></defs><path fill='url(#g)' d='M0 0h1600v900H0z'/><circle cx='1330' cy='150' r='420' fill='${colors[2]}' opacity='.23'/><circle cx='1300' cy='950' r='530' fill='${colors[2]}' opacity='.16'/><path d='M820 900L1600 120M1040 900L1600 340' stroke='${colors[2]}' stroke-width='3' opacity='.24'/></svg>`;
    const bytes = await sharp(Buffer.from(svg)).png().toBuffer();
    sampleCovers.set(`/${ORG}/events/${EVENT}/demo-cover-${i + 1}.png`, { bytes, type: 'image/png' });
  }
}
const fail = (status, message, error = 'PREVIEW_ERROR') => { const e = new Error(message); e.status = status; e.code = error; throw e; };
const defaultBuyer = { subject: 'buyer-preview', email: 'buyer@example.test', name: 'Responsável de demonstração' };
function demoBuyer(token) {
  if (!token.startsWith('local-buyer-preview.')) return defaultBuyer;
  try {
    const part = token.slice('local-buyer-preview.'.length);
    if (part.length > 3000) throw Error();
    const value = JSON.parse(Buffer.from(part, 'base64url').toString());
    if (typeof value.sub !== 'string' || !value.sub.startsWith('buyer-preview') || typeof value.email !== 'string' || typeof value.name !== 'string') throw Error();
    return { subject: value.sub, email: value.email.toLowerCase().trim(), name: value.name.slice(0,160) };
  } catch { fail(401, 'Conta de demonstração inválida.'); }
}
function buyerOrder(order, buyer) {
  const owned = order.buyer_subject === buyer.subject;
  const items = order.items.filter(i => owned || i.holder_subject === buyer.subject);
  return { id:order.id,event_id:order.event_id,organization_id:ORG,campus_id:CAMPUS,event_title:order.event_title,event_date:order.event_date,event_location:order.event_location,status:order.status,quantity:owned?order.quantity:items.length,currency:'BRL',created_at:order.created_at,expires_at:order.expires_at,
    buyer_name: owned ? order.buyer_name : null, total_cents: owned ? order.total_cents : null, financial_access: owned, payment: owned ? order.payment : null,
    caravan_id:owned?order.caravan_id:null,caravan_mode:owned?order.caravan_mode:null,caravan_name:owned?order.caravan_name:null,caravan:owned&&order.caravan?{id:order.caravan.id,name:order.caravan.name,mode:order.caravan.mode||'CENTRAL'}:null,
    items: items.map(i => ({ id:i.id,attendee_name:i.attendee_name,attendee_email:i.attendee_email,status:i.status,amount_cents: owned ? i.amount_cents : null, ticket: i.holder_subject === buyer.subject ? i.ticket : null, can_cancel: owned && i.status === 'PAID' && i.ticket?.status !== 'USED' && order.status === 'PAID', can_transfer: i.holder_subject === buyer.subject && i.can_transfer })) };
}
const activeItems = group => state.orders.filter(o => o.caravan_id === group.id).flatMap(o => o.items).filter(i => !['REFUNDED','EXPIRED','CANCELLED'].includes(i.status));
function findGroup(id) {
  return state.groups.get(id) || state.orders.find(o => o.caravan_id === id)?.caravan;
}
function groupPanel(group) {
  const orders = state.orders.filter(o => o.caravan_id === group.id);
  const counts = { pending:0,confirmed:0,checked_in:0,cancelled:0,review:0 }, participants = [];
  let anonymous = 0;
  for (const order of orders) for (const item of order.items) {
    const status = order.status === 'PAID_NEEDS_REVIEW' ? 'review' : item.ticket?.status === 'USED' ? 'checked_in' : ['REFUNDED','EXPIRED','CANCELLED'].includes(item.status) ? 'cancelled' : item.ticket?.status === 'PAID' ? 'confirmed' : 'pending';
    counts[status]++;
    if (group.mode !== 'INDIVIDUAL' || item.coordinator_name_visible && item.holder_subject === order.buyer_subject) participants.push({ display_name:item.attendee_name,registration_status:status.toUpperCase(),checked_in:status==='checked_in' }); else anonymous++;
  }
  return { id:group.id,event_id:EVENT,organization_id:ORG,name:group.name,origin:group.origin||null,mode:group.mode||'CENTRAL',status:'ACTIVE',created_at:group.created_at||iso(Date.now()),counts,participants,anonymous_participants_count:anonymous,truncated:false,invitations:[...state.invites.values()].filter(i=>i.caravan_id===group.id).map(({invite_id,expires_at,revoked_at})=>({invite_id,expires_at,revoked_at})) };
}
function invitation(token) {
  const invite = state.invites.get(token), group = invite && findGroup(invite.caravan_id);
  if (!state.event.caravan_enabled || !invite || !group || invite.revoked_at || new Date(invite.expires_at).getTime() <= Date.now() || !state.page.published_document) fail(404, 'Convite indisponível, expirado ou revogado.', 'CARAVAN_INVITE_UNAVAILABLE');
  return { invite, group };
}
function issue(order) {
  order.status = 'PAID'; order.payment = null;
  for (const item of order.items) {
    item.status = 'PAID'; item.can_transfer = true;
    item.ticket ||= { id: 'DEMO-TICKET-' + randomUUID(), qrcode_token: 'DEMO-SEM-VALIDADE-' + randomUUID(), short_code: 'DEMO-' + randomUUID().slice(0, 6).toUpperCase(), status: 'PAID' };
  }
  order.settlement.status = 'PAID';
}
function buildOrder({ names, caravan = null, total, amounts, status = 'AWAITING_PAYMENT', seed = false, buyer = defaultBuyer, shareName = false }) {
  const rate = state.policy.platform_fee_bps, fee = Math.round(total * rate / 10000);
  const order = {
    id: 'DEMO-' + randomUUID().slice(0, 8).toUpperCase(), event_id: EVENT, organization_id: ORG, campus_id: CAMPUS,
    event_title: state.event.title, event_date: state.event.start_date, event_location: state.event.location,
    buyer_name: buyer.name, buyer_subject: buyer.subject, buyer_email: buyer.email, quantity: names.length, status,
    total_cents: total, financial_access: true, currency: 'BRL', created_at: iso(Date.now()), expires_at: iso(Date.now() + 900000),
    caravan_id: caravan?.id || null, caravan_name: caravan?.name || null, caravan_mode: caravan?.mode || (caravan ? 'CENTRAL' : null), caravan,
    payment: { pix_copy_paste: 'SIMULACAO-LOCAL-SEM-VALOR-NAO-E-UM-PIX-' + randomUUID(), expires_at: iso(Date.now() + 900000) },
    settlement: { status: 'PENDING', policy_revision: state.policy.revision, platform_fee_bps: rate, platform_fee_cents: fee, church_net_cents: total - fee, refunded_gross_cents: 0, refunded_fee_cents: 0, gateway_cost_cents: null },
    items: names.map((p, i) => ({ id: 'DEMO-ITEM-' + randomUUID().slice(0, 8), attendee_name: typeof p === 'string' ? p : p.name, attendee_email: p.email, amount_cents: amounts[i], holder_subject: buyer.subject, coordinator_name_visible: shareName, status: 'RESERVED', can_transfer: false, ticket: null, lot_id: state.event.lots[0].id })), seed,
  };
  if (status === 'PAID') issue(order);
  return order;
}
function reset() {
  const now = Date.now();
  state = { orders: [], groups: new Map(), invites: new Map(), groupIntentions: new Map(), transfers: new Map(), intentions: new Map(), media: new Map(sampleCovers), uploaded: new Map(), sequence: 1,
    policy: { revision: 1, enabled: true, platform_fee_bps: 500, environment: 'development', gateway_cost_bearer: 'PLATFORM', payout_mode: 'MANUAL' },
    event: { id: EVENT, organization_id: ORG, campus_id: CAMPUS, title: 'Encontro de Comunidades', description: 'Um encontro para aprender, compartilhar e caminhar juntos. Esta é uma demonstração do Faith Hubs.', start_date: '2027-01-23T12:00:00Z', end_date: '2027-01-23T21:00:00Z', image_url: '', location: 'Centro de Encontros · local demonstrativo', status: 'PUBLISHED', type: 0, sales_timezone: 'America/Sao_Paulo', lot_auto_transition: true, lot_auto_transition_trigger: 'BOTH', caravan_enabled: true, caravan_min_size: 2, caravan_max_size: 50, caravan_max_per_buyer: 100, caravan_discount_bps: 500, capacity: 250,
      lots: [{ id: 'lot-first', name: '1º lote', category_id: 'Geral', sort_order: 1, status: 'ACTIVE', price: 50, total_capacity: 100, available_capacity: 98, sales_window_version: 2, sales_start_date: iso(now - 86400000), sales_end_date: iso(now + 3 * 86400000) },
        { id: 'lot-second', name: '2º lote', category_id: 'Geral', sort_order: 2, status: 'ACTIVE', price: 65, total_capacity: 120, available_capacity: 120, sales_window_version: 2, sales_start_date: iso(now + 3 * 86400000), sales_end_date: '2027-01-23T03:00:00Z' }] },
  };
  const doc = defaultEventPage(state.event);
  doc.blocks.find(b => b.type === 'hero').content.title = 'Juntos, seguimos mais longe';
  doc.blocks.find(b => b.type === 'hero').content.images = Array.from({ length: 3 }, (_, i) => ({ image_url: `${MEDIA}/${ORG}/events/${EVENT}/demo-cover-${i + 1}.png`, alt: `Capa ilustrativa ${i + 1} da simulação local` }));
  doc.blocks.find(b => b.type === 'about').content.text = 'Reserve um tempo para estar junto da sua comunidade. Você pode participar individualmente ou reunir sua caravana, com um ingresso para cada pessoa.';
  Object.assign(doc.blocks.find(b => b.type === 'agenda'), { visible: true, content: { title: 'Um dia para se conectar', items: [{ time: '09h', title: 'Boas-vindas', text: 'Recepção e encontro das caravanas.' }, { time: '10h', title: 'Compartilhar e aprender', text: 'Conteúdo, conversas e momentos em comunidade.' }, { time: '16h', title: 'Celebração de encerramento', text: 'Um momento para levar a experiência adiante.' }] } });
  Object.assign(doc.blocks.find(b => b.type === 'faq'), { visible: true, content: { title: 'Antes de participar', items: [{ title: 'Posso comprar para uma caravana?', text: 'Sim. Um responsável informa os participantes e faz uma compra central. Cada pessoa recebe um ingresso individual.' }, { title: 'Cada integrante pode pagar seu ingresso?', text: 'Sim. Em Organizar caravana, crie o grupo e compartilhe o convite. Cada integrante entra com a própria conta e compra um ingresso para si.' }, { title: 'Preciso instalar um aplicativo?', text: 'Não. A inscrição e a consulta dos ingressos acontecem por esta página.' }, { title: 'Existe uma cobrança nesta demonstração?', text: 'Não. Todos os dados, ingressos e pagamentos deste localhost são fictícios.' }] } });
  state.page = { event_id: EVENT, organization_id: ORG, revision: 1, published_revision: 1, slug: 'encontro-preview', document: clone(doc), published_document: clone(doc), public_url: PUBLIC + PAGE, published_at: iso(now) };
  state.versions = [{ revision: 1, action: 'publish', created_at: iso(now), document: clone(doc) }];
  state.orders.push(buildOrder({ names: ['Ana Silva', 'Bruno Souza'], caravan: { id: 'caravan-preview', name: 'Caravana Esperança', mode:'CENTRAL', owner_subject:defaultBuyer.subject, origin: 'Comunidade de demonstração' }, total: 9500, amounts: [4750, 4750], status: 'PAID', seed: true }));
}
reset();
function availableOffers() {
  const now = Date.now(), categories = new Map();
  for (const lot of [...state.event.lots].sort((a,b) => a.sort_order - b.sort_order)) {
    if (lot.status !== 'ACTIVE' || lot.auto_closed_at || new Date(lot.sales_start_date || 0).getTime() > now || lot.sales_end_date && new Date(lot.sales_end_date).getTime() <= now) continue;
    if (state.event.lot_auto_transition && categories.has(lot.category_id)) continue;
    if (lot.available_capacity <= 0) continue;
    categories.set(lot.category_id, lot);
  }
  return [...categories.values()].map(l => ({ lot_id: l.id, name: l.name, category_id: l.category_id, category_name: l.category_id, price_cents: Math.round(l.price * 100), available_capacity: l.available_capacity, offer_version: lotOfferVersion(state.event, l) }));
}
function publicPayload() {
  if (!state.page.published_document || state.event.status !== 'PUBLISHED') fail(404, 'A página está despublicada na simulação.');
  return { data: { organization_id: ORG, event_id: EVENT, organization_name: 'Comunidade Esperança', organization_slug: 'igreja-preview', event: { ...clone(state.event), timezone: state.event.sales_timezone }, document: clone(state.page.published_document), revision: state.page.published_revision, public_url: state.page.public_url, features: { hero_carousel: true, checkout: true, caravans: !!state.event.caravan_enabled, caravan_individual_signup: !!state.event.caravan_enabled } } };
}
function refund(order, item) {
  if (item.ticket?.status === 'USED') fail(409, 'Este ingresso já foi utilizado.');
  item.status = 'REFUNDED'; item.can_transfer = false;
  if (item.ticket) item.ticket.status = 'CANCELED';
  const lot = state.event.lots.find(l => l.id === item.lot_id); if (lot) lot.available_capacity++;
  const refunded = order.items.filter(i => i.status === 'REFUNDED').reduce((n,i) => n + i.amount_cents, 0);
  order.settlement.refunded_gross_cents = refunded;
  order.settlement.refunded_fee_cents = Math.round(refunded * order.settlement.platform_fee_bps / 10000);
  order.settlement.status = refunded === order.total_cents ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
  if (refunded === order.total_cents) order.status = 'REFUNDED';
}
function expireReservations() {
  for (const order of state.orders) {
    if (order.status !== 'AWAITING_PAYMENT' || new Date(order.expires_at).getTime() > Date.now()) continue;
    order.status = 'EXPIRED'; order.payment = null;
    for (const item of order.items) {
      if (item.status !== 'RESERVED') continue;
      item.status = 'EXPIRED';
      const lot = state.event.lots.find(l => l.id === item.lot_id);
      if (lot) lot.available_capacity++;
    }
  }
}
const html = () => `<!doctype html><html lang='pt-BR'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>Faith Hubs · Simulação de Eventos</title><style>
*{box-sizing:border-box}body{margin:0;background:#f5f8fa;color:#132833;font:16px system-ui,sans-serif}main{max-width:1120px;margin:auto;padding:44px 24px}header{display:flex;align-items:center;justify-content:space-between;gap:20px}.brand{font-weight:850;font-size:20px;letter-spacing:-.5px}.badge{background:#fff0cd;color:#805600;border-radius:30px;padding:9px 15px;font-size:12px;font-weight:750}h1{font-size:clamp(34px,5vw,58px);line-height:1.06;max-width:750px;margin:52px 0 18px;letter-spacing:-2px}p{line-height:1.65;color:#526773}.intro{max-width:700px;font-size:18px}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;margin:32px 0}.card{background:white;border:1px solid #dce6e9;border-radius:20px;padding:26px;display:flex;flex-direction:column;align-items:flex-start}.step{font-size:12px;font-weight:800;color:#0f766e;letter-spacing:2px}h2{font-size:23px;letter-spacing:-.7px;margin:18px 0 3px}.card p{font-size:14px;flex:1}.button,button{font:inherit;cursor:pointer;border:0;border-radius:12px;padding:13px 18px;background:#0f766e;color:white;text-decoration:none;font-weight:650}button.secondary,.button.secondary{background:#e6eff1;color:#164a51}button.danger{background:#fff1ef;color:#9b342b}.controls{background:#fff;border:1px solid #dce6e9;border-radius:20px;padding:26px}.actions{display:flex;gap:12px;flex-wrap:wrap;margin:18px 0}.stats{display:flex;gap:12px;flex-wrap:wrap}.stat{background:#edf4f5;padding:14px 18px;border-radius:12px;min-width:170px}.stat strong{display:block;font-size:22px}.status{font-size:14px;color:#0f766e;min-height:24px}.guide{margin:28px 0;padding:0 0 0 22px;color:#526773;line-height:1.85}.note{font-size:13px}.links{display:flex;gap:16px;flex-wrap:wrap}.links a{color:#0f766e}@media(max-width:750px){.cards{grid-template-columns:1fr}header{align-items:flex-start}.badge{max-width:170px}h1{margin-top:35px}.stat{flex:1;min-width:140px}}
</style></head><body><main><header><div class='brand'>Faith Hubs <span style='color:#0f766e'>Studio</span></div><span class='badge'>SIMULAÇÃO LOCAL · sem cobrança real</span></header><h1>Do evento ao ingresso.<br>Uma jornada para avaliar.</h1><p class='intro'>Explore os lotes, publique a página do encontro e compre para uma caravana. Studio e página pública compartilham os dados desta simulação.</p><section class='cards'><article class='card'><span class='step'>01 · ORGANIZAR</span><h2>Studio de Eventos</h2><p>Revise os lotes e suas datas, personalize os blocos da página e acompanhe inscrições e entradas.</p><a class='button' href='${STUDIO}' target='_blank'>Abrir Studio ↗</a></article><article class='card'><span class='step'>02 · PARTICIPAR</span><h2>Página pública</h2><p>Explore as capas em carrossel, a compra centralizada e a caravana em que cada integrante paga seu ingresso.</p><a class='button' href='${PUBLIC + PAGE}' target='_blank'>Abrir página do evento ↗</a></article><article class='card'><span class='step'>03 · ACOMPANHAR</span><h2>Percentual e financeiro</h2><p>Altere o percentual fictício no Master. Cada pedido preserva a taxa que estava configurada na compra.</p><a class='button secondary' href='${STUDIO}/?view=policy&role=SUPERADMIN' target='_blank'>Abrir configuração Master ↗</a></article></section><section class='controls'><span class='step'>CONTROLES DA SIMULAÇÃO</span><h2>Avance a jornada quando quiser</h2><p>Após reservar na página pública, confirme o Pix por aqui e atualize o pedido. Nenhum código gerado permite um pagamento ou acesso real.</p><div class='stats' id='stats'></div><div class='actions'><button data-action='confirm-latest-payment'>Confirmar último Pix simulado</button><button class='secondary' data-action='advance-lot'>Encerrar 1º lote / abrir 2º</button><button class='secondary' data-action='toggle-page'>Publicar / despublicar LP</button><button class='danger' data-action='reset'>Reiniciar demonstração</button></div><p class='status' id='status' role='status'></p><div class='links'><a href='${STUDIO}/?role=TREASURER' target='_blank'>Visão da Tesouraria ↗</a><a href='${STUDIO}/?role=LEADER' target='_blank'>Visão do Líder ↗</a></div></section><ol class='guide'><li>Abra o Studio, escolha o evento e navegue pelas abas.</li><li>Em Página pública, edite, salve o rascunho e publique. Atualize a LP para conferir.</li><li>Na LP, marque compra por caravana e preencha os participantes.</li><li>Reserve com Pix e use o botão de confirmação desta central. Atualize o pedido para ver os QRs individuais.</li><li>Solicite um cancelamento na LP e acompanhe/aprove no Studio. O financeiro reflete o estorno simulado.</li></ol><p class='note'>Tudo fica somente na memória deste processo. Reiniciar limpa as alterações e repõe os exemplos. O percentual inicial de 5% é fictício; as tarifas são absorvidas pela plataforma. Login e cadastro são simulados, com código <strong>123456</strong>. Modo de adesão com pagamentos individuais ainda não faz parte desta prévia.</p></main><script>
async function refresh(){const r=await fetch('/api/__preview/state');const s=await r.json();document.getElementById('stats').replaceChildren(...[['Lote atual',s.current_lot],['Pagamentos pendentes',s.pending],['Ingressos confirmados',s.confirmed],['Percentual fictício',s.percentage+'%']].map(x=>{const card=document.createElement('div'),label=document.createElement('span'),value=document.createElement('strong');card.className='stat';label.textContent=x[0];value.textContent=x[1];card.append(label,value);return card}))}
for(const b of document.querySelectorAll('[data-action]'))b.onclick=async()=>{if(b.dataset.action==='reset'&&!confirm('Apagar os dados desta demonstração e restaurar os exemplos?'))return;try{b.disabled=true;const r=await fetch('/api/__preview/'+b.dataset.action,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer local-buyer-preview'},body:'{}'});const s=await r.json();document.getElementById('status').textContent=s.message||'Atualizado. Recarregue a tela aberta para conferir.';await refresh()}finally{b.disabled=false}};refresh();setInterval(refresh,4000);
</script></body></html>`;

export async function startEventsLocalPreview() {
  await prepareSampleCovers(); reset();
  const server = http.createServer(async (req, res) => {
    const json = (value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
    try {
      const origin = req.headers.origin;
      if (origin && !origins.has(origin)) { json({ message: 'Somente origens locais são permitidas.' }, 403); return; }
      if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,x-organization-id,x-campus-id');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      const url = new URL(req.url, CENTRAL), route = url.pathname.replace(/^\/api/, '');
      if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(html()); return; }
      if (!url.pathname.startsWith('/api/')) { json({}, 404); return; }
      expireReservations();
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 10 * 1024 * 1024) fail(413, 'Use arquivos de até 10 MB.'); chunks.push(chunk); }
      const bytes = Buffer.concat(chunks);
      if (route.startsWith('/demo-uploads/') && req.method === 'PUT') {
        const id = route.split('/').pop(); const target = state.uploaded.get(id); if (!target) fail(404, 'Upload não encontrado.');
        if (!/^image\/(jpeg|png|webp|gif)$/.test(String(req.headers['content-type']))) fail(400, 'Use uma imagem JPG, PNG, WEBP ou GIF.');
        state.media.set(target, { bytes, type: req.headers['content-type'] }); json({ stored: true }); return;
      }
      if (route.startsWith('/demo-media/') && req.method === 'GET') { const media = state.media.get(route.slice('/demo-media'.length)); if (!media) fail(404, 'Imagem não encontrada.'); res.writeHead(200, { 'Content-Type': media.type }); res.end(media.bytes); return; }
      const body = bytes.length ? JSON.parse(bytes.toString()) : {};
      const token = String(req.headers.authorization || '').replace('Bearer ', '');
      const demoRole = /^demoAdmin-token:(SUPERADMIN|PASTOR|ADMIN|TREASURER|LEADER|VOLUNTEER|MEMBER)$/.exec(token)?.[1];
      const isDemo = !!demoRole || token.startsWith('local-buyer-preview.') || ['demoAdmin-token', 'local-event-preview', 'local-buyer-preview'].includes(token);
      const isAdmin = !!demoRole || ['demoAdmin-token', 'local-event-preview'].includes(token);
      const role = demoRole || 'ADMIN';
      const buyer = demoBuyer(token);
      const scope = body.organization_id || url.searchParams.get('organization_id') || req.headers['x-organization-id'];
      if (scope && ![ORG, 'global'].includes(scope)) fail(403, 'Organização fora da simulação.');
      if (route === '/__preview/state') { json({ current_lot: availableOffers()[0]?.name || 'Sem lote disponível', pending: state.orders.filter(o => o.status === 'AWAITING_PAYMENT').length, confirmed: state.orders.flatMap(o => o.items).filter(i => i.ticket && ['PAID','USED'].includes(i.ticket.status)).length, percentage: state.policy.platform_fee_bps / 100, page_published: !!state.page.published_document }); return; }
      if (route.startsWith('/__preview/') && req.method === 'POST') {
        if (!isDemo) fail(401, 'Controle disponível somente na simulação.');
        const action = route.split('/').pop(); let message;
        if (action === 'reset') { reset(); message = 'Exemplos restaurados. Atualize o Studio e a LP.'; }
        else if (action === 'confirm-latest-payment') { const o = [...state.orders].reverse().find(o => o.status === 'AWAITING_PAYMENT' && (isAdmin || o.buyer_subject === buyer.subject)); if (!o) fail(409, 'Nenhum Pix está pendente. Faça uma reserva na LP primeiro.'); issue(o); message = 'Pix fictício confirmado. Atualize o pedido na LP para ver os ingressos.'; }
        else if (action === 'advance-lot') { const first = state.event.lots[0], next = state.event.lots[1]; first.sales_end_date = iso(Date.now() - 1000); first.auto_closed_at = iso(Date.now()); if (next) next.sales_start_date = iso(Date.now() - 1000); message = '1º lote encerrado. A nova oferta usa o 2º lote; reservas existentes preservam o preço.'; }
        else if (action === 'toggle-page') { state.page.published_document = state.page.published_document ? null : clone(state.page.document); state.page.published_revision = state.page.published_document ? state.page.revision : 0; message = state.page.published_document ? 'Página publicada na simulação.' : 'Página despublicada. Compras existentes continuam acessíveis pela conta.'; }
        else fail(404, 'Controle não encontrado.');
        json({ message }); return;
      }
      if (route === '/public/events/igreja-preview/encontro-preview') { json(publicPayload()); return; }
      if (route.endsWith('/purchase-context')) { if (!isDemo) fail(401, 'Entre na conta de demonstração.'); if (!state.orders.some(o => o.buyer_subject === buyer.subject || o.items.some(i=>i.holder_subject===buyer.subject)) && ![...state.groups.values()].some(g=>g.owner_subject===buyer.subject)) fail(404,'Nenhuma compra ou caravana nesta conta fictícia.'); json({ data: { organization_id: ORG, event_id: EVENT, organization_name: 'Comunidade Esperança' } }); return; }
      if (route === '/feature-flags') { json({ flags: Object.fromEntries(['events.module_enabled','events.commerce_v2','events.public_pages','events.public_checkout','events.page_builder','events.hero_carousel','events.caravan_sales','events.caravan_individual_signup','events.lot_auto_transition','events.paid_ticketing'].map(k => [k, true])), catalog: [] }); return; }
      if (route === '/events/' + EVENT + '/offers') { json({ event_id: EVENT, offers: availableOffers(), can_checkout: true, caravan_enabled: state.event.caravan_enabled, caravan_individual_enabled: state.event.caravan_enabled, caravan_rules: { min_size: state.event.caravan_min_size, max_size: state.event.caravan_max_size, discount_bps: state.event.caravan_discount_bps }, payment_methods: state.policy.enabled ? ['PIX','FREE'] : ['FREE'], max_quantity: 50, buyer_limit: 100 }); return; }
      const previewInvite = route.match(/^\/event-caravans\/invitations\/([^/]+)$/);
      if (previewInvite) { const {invite,group}=invitation(previewInvite[1]); json({data:{organization_id:ORG,event_id:EVENT,caravan:{id:group.id,name:group.name,origin:group.origin||null,mode:'INDIVIDUAL'},expires_at:invite.expires_at,max_size:state.event.caravan_max_size,min_size:1}}); return; }
      if (!isDemo) fail(401, 'Use uma conta fictícia desta prévia.');
      if (route === '/members/me') { json({ data: { id: 'admin-preview', userId: 'admin-preview', name: 'Administrador da simulação', role, organization_id: ORG, campus_id: CAMPUS } }); return; }
      if (route === '/event-platform/settings') {
        if (!isAdmin || role !== 'SUPERADMIN') fail(403, 'A configuração global é restrita ao perfil Master demonstrativo.');
        if (req.method === 'PUT') { if (body.expected_revision !== state.policy.revision) fail(409, 'Atualize a configuração antes de salvar.'); if (!Number.isInteger(body.platform_fee_bps) || body.platform_fee_bps < 0 || body.platform_fee_bps > 10000) fail(400, 'Percentual inválido.'); state.policy = { ...state.policy, enabled: body.enabled === true, platform_fee_bps: body.platform_fee_bps, revision: state.policy.revision + 1 }; }
        json({ data: state.policy }); return;
      }
      if (route === '/events') {
        if (req.method === 'POST') { if (!isAdmin || role === 'TREASURER') fail(403, 'Somente gestão pode editar o evento.'); const prior = state.event; state.event = { ...prior, ...body, lots: (body.lots || prior.lots).map(l => { const old = prior.lots.find(p => p.id === l.id); const used = old ? old.total_capacity - old.available_capacity : 0; if (Number(l.total_capacity) < used) fail(409, 'A capacidade não pode ser menor que as vagas consumidas.'); return { ...old, ...l, id: l.id || 'DEMO-LOT-' + randomUUID().slice(0,8), available_capacity: Number(l.total_capacity) - used, ...(l.reopen ? { auto_closed_at: null } : {}) }; }) }; json({ id: EVENT }); return; }
        json({ data: [state.event] }); return;
      }
      if (route === '/events/' + EVENT) { json({ data: state.event }); return; }
      if (route.startsWith('/events/' + EVENT + '/page')) {
        if (!isAdmin) fail(403, 'Somente gestão pode editar a página.');
        const action = route.split('/').pop();
        if (action === 'history') { json({ data: state.versions.map(({ document, ...v }) => v).reverse() }); return; }
        if (req.method !== 'GET') {
          if (body.expected_revision !== state.page.revision) fail(409, 'Outra edição alterou a página. Recarregue.');
          if (action === 'page') state.page.document = validateEventPage(body.document);
          if (action === 'restore') { const v = state.versions.find(v => v.revision === body.revision); if (!v) fail(404, 'Revisão não encontrada.'); state.page.document = clone(v.document); }
          state.page.revision++;
          if (action === 'publish') { state.page.published_document = clone(state.page.document); state.page.published_revision = state.page.revision; state.page.published_at = iso(Date.now()); }
          if (action === 'unpublish') { state.page.published_document = null; state.page.published_revision = 0; }
          state.versions.push({ revision: state.page.revision, action, created_at: iso(Date.now()), document: clone(state.page.document) });
        }
        json({ data: state.page }); return;
      }
      if (['/upload-url','/uploads/url'].includes(route)) { if (!isAdmin) fail(403, 'Upload restrito à gestão.'); const ext = ({ 'image/png':'png', 'image/jpeg':'jpg', 'image/webp':'webp', 'image/gif':'gif' })[url.searchParams.get('contentType')]; if (!ext) fail(400, 'Use uma imagem JPG, PNG, WEBP ou GIF.'); const id = randomUUID() + '.' + ext; const target = '/' + ORG + '/events/' + EVENT + '/' + id; state.uploaded.set(id, target); json({ uploadUrl: API + '/demo-uploads/' + id, fileUrl: MEDIA + target, publicUrl: MEDIA + target }); return; }
      if (route === '/event-caravans' && req.method === 'POST') {
        if(body.mode!=='INDIVIDUAL'||!body.name?.trim()||!body.idempotency_key) fail(400,'Informe o nome e a modalidade da caravana.');
        const key=buyer.subject+'|'+body.idempotency_key, intent=hash(body), prior=state.groupIntentions.get(key);
        if(prior){if(prior.hash!==intent)fail(409,'A intenção de criação contém outros dados.');json({data:groupPanel(state.groups.get(prior.id))});return;}
        if(!state.event.caravan_enabled)fail(409,'Caravanas estão desativadas neste evento.','CARAVAN_INDIVIDUAL_DISABLED');
        const group={id:'DEMO-CARAVAN-'+randomUUID().slice(0,8),event_id:EVENT,organization_id:ORG,name:body.name.trim(),origin:body.origin||null,mode:'INDIVIDUAL',owner_subject:buyer.subject,status:'ACTIVE',created_at:iso(Date.now())};
        state.groups.set(group.id,group);state.groupIntentions.set(key,{hash:intent,id:group.id});json({data:groupPanel(group)},201);return;
      }
      const groupRoute=route.match(/^\/event-caravans\/([^/]+)(?:\/invites(?:\/([^/]+)\/revoke)?)?$/);
      if(groupRoute&&groupRoute[1]!=='me') {
        const group=findGroup(groupRoute[1]);if(!group||group.owner_subject!==buyer.subject)fail(404,'Caravana não encontrada nesta conta.');
        if(req.method==='GET'){json({data:groupPanel(group)});return;}
        if(groupRoute[2]){const v=[...state.invites.values()].find(v=>v.invite_id===groupRoute[2]&&v.caravan_id===group.id);if(!v)fail(404,'Convite não encontrado.');v.revoked_at ||= iso(Date.now());json({revoked:true});return;}
        if(!route.endsWith('/invites')||group.mode!=='INDIVIDUAL')fail(409,'A modalidade não permite convite de adesão individual.');
        if(!state.event.caravan_enabled)fail(409,'Novos convites estão desativados neste evento.','CARAVAN_INDIVIDUAL_DISABLED');
        if(!state.page.published_document)fail(409,'Publique a página para compartilhar o convite.');
        const expiry=body.expires_at?new Date(body.expires_at).getTime():Date.now()+7*86400000;if(!Number.isFinite(expiry)||expiry<=Date.now()+60000||expiry>Date.now()+30*86400000)fail(400,'Validade entre um minuto e 30 dias.');
        const token=randomBytes(32).toString('base64url'),v={invite_id:'DEMO-INVITE-'+randomUUID().slice(0,8),caravan_id:group.id,expires_at:iso(expiry),revoked_at:null};state.invites.set(token,v);
        json({data:{...v,token,join_url:PUBLIC+PAGE+'?caravana='+encodeURIComponent(token)}});return;
      }
      if (route === '/event-orders' && req.method === 'POST') {
        const intention = hash(body), intentionKey=buyer.subject+'|'+body.idempotency_key, old = state.intentions.get(intentionKey);
        if (old) { if (old.hash !== intention) fail(409, 'A intenção já contém outros dados.'); json({ data: buyerOrder(old.order,buyer) }); return; }
        if (!state.page.published_document || state.event.status !== 'PUBLISHED') fail(409, 'Página indisponível para novas compras.');
        const offer = availableOffers().find(o => o.lot_id === body.lot_id); if (!offer || offer.offer_version !== body.offer_version) fail(409, 'O lote ou preço mudou. Atualize a oferta e confirme novamente.', 'OFFER_CHANGED');
        const participants = body.participants; if (!Array.isArray(participants) || !participants.length || participants.some(p => !p.name?.trim())) fail(400, 'Preencha os participantes.');
        let invitedGroup=null;
        if(body.caravan_invite_token){if(body.caravan||participants.length!==1)fail(409,'Cada integrante compra somente o próprio ingresso por convite.');invitedGroup=invitation(body.caravan_invite_token).group;const existing=activeItems(invitedGroup);if(existing.some(i=>i.holder_subject===buyer.subject))fail(409,'Você já possui uma inscrição ativa nesta caravana.','CARAVAN_ALREADY_JOINED');if(existing.length>=state.event.caravan_max_size)fail(409,'Caravana com limite de participantes atingido.','CARAVAN_FULL');}
        else if(participants.length>1&&!body.caravan)fail(409,'Selecione compra por caravana para vários participantes.');
        const countActive = o => o.items.filter(i=>!['REFUNDED','CANCELLED','EXPIRED'].includes(i.status)).length;
        if (state.event.capacity && state.orders.reduce((n,o)=>n+countActive(o),0)+participants.length>Number(state.event.capacity))fail(409,'A capacidade do evento foi atingida.','INSUFFICIENT_CAPACITY');
        if (state.orders.filter(o=>o.buyer_subject===buyer.subject).reduce((n,o)=>n+countActive(o),0)+participants.length>state.event.caravan_max_per_buyer)fail(409,'Limite de ingressos desta conta atingido.','BUYER_LIMIT_REACHED');
        if (participants.length > offer.available_capacity) fail(409, 'Não há vagas suficientes para todos os participantes.', 'INSUFFICIENT_CAPACITY');
        if (body.caravan && (!state.event.caravan_enabled || participants.length < state.event.caravan_min_size || participants.length > state.event.caravan_max_size)) fail(409, 'Confira o mínimo e máximo da caravana.');
        const amounts = allocateAmounts(offer.price_cents, participants.length, body.caravan ? state.event.caravan_discount_bps : 0), total = amounts.reduce((a,b) => a+b,0);
        if (total && !state.policy.enabled) fail(409, 'O recebimento simulado está desativado no Master.');
        let caravan = invitedGroup;
        if(body.caravan){if(body.caravan.id){caravan=findGroup(body.caravan.id);if(!caravan||caravan.mode==='INDIVIDUAL'||caravan.owner_subject!==buyer.subject)fail(404,'Caravana centralizada não encontrada nesta conta.');}else{caravan={id:'DEMO-CARAVAN-'+randomUUID().slice(0,8),name:body.caravan.name||'Caravana',origin:body.caravan.origin||'',mode:'CENTRAL',status:'ACTIVE',owner_subject:buyer.subject,created_at:iso(Date.now())};state.groups.set(caravan.id,caravan);}}
        const order = buildOrder({ names: participants, total, amounts, caravan, buyer, shareName:body.share_name_with_coordinator===true, status: total ? 'AWAITING_PAYMENT' : 'PAID' });
        order.items.forEach(i => i.lot_id = offer.lot_id); state.event.lots.find(l => l.id === offer.lot_id).available_capacity -= participants.length;
        state.orders.push(order); state.intentions.set(intentionKey, { hash: intention, order }); json({ data: buyerOrder(order,buyer) }, 201); return;
      }
      if (route === '/event-orders/me') { json({ data: state.orders.filter(o=>o.buyer_subject===buyer.subject||o.items.some(i=>i.holder_subject===buyer.subject)).map(o=>buyerOrder(o,buyer)) }); return; }
      if (route === '/event-caravans/me') { const groups = new Map([...state.groups.values()].filter(g=>g.owner_subject===buyer.subject).map(g=>[g.id,{...g,event_id:EVENT,status:g.status||'ACTIVE',participants_count:0,checked_in_count:0}])); for (const o of state.orders.filter(o => o.caravan&&o.caravan.owner_subject===buyer.subject)) { const c = groups.get(o.caravan.id) || { ...o.caravan, event_id: EVENT, status: 'ACTIVE', participants_count: 0, checked_in_count: 0 }; c.participants_count += o.items.filter(i => !['REFUNDED','CANCELLED','EXPIRED'].includes(i.status)).length; c.checked_in_count += o.items.filter(i => i.ticket?.status === 'USED').length; groups.set(c.id, c); } json({ data: [...groups.values()] }); return; }
      if (route === '/events/' + EVENT + '/orders') { if(!isAdmin||!['SUPERADMIN','PASTOR','ADMIN','TREASURER','LEADER'].includes(role))fail(403,'Consulta restrita à equipe de atendimento.'); const financial=role!=='LEADER';const data=state.orders.map(o=>({id:o.id,event_id:EVENT,status:o.status,buyer_name:o.buyer_name,quantity:o.quantity,total_cents:financial?o.total_cents:null,financial_access:financial,caravan_id:o.caravan_id,caravan_name:o.caravan_name,caravan_mode:o.caravan_mode,caravan:o.caravan?{id:o.caravan.id,name:o.caravan.name,mode:o.caravan.mode||'CENTRAL'}:null,settlement:financial?clone(o.settlement):undefined,items:o.items.map(i=>({id:i.id,attendee_name:i.attendee_name,status:i.status,amount_cents:financial?i.amount_cents:null,ticket:i.ticket?{id:i.ticket.id,status:i.ticket.status}:null}))}));json({data}); return; }
      const itemRoute = route.match(/^\/event-orders\/([^/]+)\/items\/([^/]+)\/(cancel|transfer)$/);
      if (itemRoute) { const order = state.orders.find(o => o.id === itemRoute[1]), item = order?.items.find(i => i.id === itemRoute[2]); if (!item) fail(404, 'Ingresso não encontrado.'); if (itemRoute[3] === 'cancel') { if (body.approve) { if (!isAdmin || !['ADMIN','SUPERADMIN','PASTOR','TREASURER'].includes(role)) fail(403, 'A aprovação exige perfil financeiro.'); if(item.status!=='CANCEL_REQUESTED')fail(409,'Registre a solicitação antes de aprovar.'); refund(order, item); } else { if(order.buyer_subject!==buyer.subject)fail(404,'Pedido não encontrado nesta conta.'); item.status = 'CANCEL_REQUESTED'; item.can_transfer = false; } json({ data: isAdmin&&body.approve?{approved:true}:buyerOrder(order,buyer) }); return; } if (!item.can_transfer||item.holder_subject!==buyer.subject) fail(409, 'O ingresso não pode ser transferido neste estado.'); const token = 'DEMO-TRANSFER-' + randomUUID(); state.transfers.set(token, { order, item, email: body.recipient_email?.trim().toLowerCase(), expires_at:Date.now()+86400000 }); json({ data: { claim_token: token, expires_at: iso(Date.now() + 86400000) } }); return; }
      if (route === '/event-transfers/accept') { const t = state.transfers.get(body.token); if (!t||t.email!==buyer.email||t.expires_at<=Date.now()) fail(404, 'Código indisponível para esta conta.'); if(t.item.ticket?.status!=='PAID')fail(409,'Ingresso indisponível para transferência.'); if(t.order.caravan_mode==='INDIVIDUAL'&&activeItems(t.order.caravan).some(i=>i!==t.item&&i.holder_subject===buyer.subject))fail(409,'Você já possui uma inscrição ativa nesta caravana.','CARAVAN_ALREADY_JOINED'); t.item.ticket = { id: 'DEMO-TRANSFERRED-' + randomUUID(), qrcode_token: 'DEMO-TRANSFERRED-SEM-VALIDADE-' + randomUUID(), short_code: 'DEMO-NOVO', status: 'PAID' }; t.item.status = 'PAID';t.item.holder_subject=buyer.subject;t.item.coordinator_name_visible=false;t.item.attendee_name=buyer.name;t.item.attendee_email=buyer.email; state.transfers.delete(body.token); json({ data: buyerOrder(t.order,buyer) }); return; }
      const orderRoute = route.match(/^\/event-orders\/([^/]+)$/); if (orderRoute) { const o = state.orders.find(o => o.id === orderRoute[1]); if (!o||o.buyer_subject!==buyer.subject&&!o.items.some(i=>i.holder_subject===buyer.subject)) fail(404, 'Pedido não encontrado nesta conta.'); json({ data: buyerOrder(o,buyer) }); return; }
      if (route === '/tickets/scan') { if (!isAdmin) fail(403, 'Validação disponível no Studio.'); const item = state.orders.flatMap(o => o.items).find(i => [i.ticket?.qrcode_token,i.ticket?.short_code,i.ticket?.id].includes(body.token)); if (!item?.ticket) fail(404, 'Use o código DEMO de um ingresso confirmado.'); if (item.ticket.status !== 'PAID') fail(409, 'Ingresso usado ou cancelado.'); item.ticket.status = 'USED'; item.can_transfer = false; json({ isValid: true, attendee_name: item.attendee_name, event: state.event.title, message: 'Entrada fictícia validada. Nenhuma entrada real foi registrada.' }); return; }
      json({ message: 'Rota não disponível nesta simulação.' }, 404);
    } catch (e) { json({ message: e.message || 'Não foi possível concluir a simulação.', error: e.code || 'PREVIEW_ERROR' }, e.status || 400); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(5203, '127.0.0.1', resolve); });
  let studio, publicPage;
  try {
    const [{ startEventStudioPreview }, { startPublicEventPreview }] = await Promise.all([import(pathToFileURL(path.join(root, 'faith-hub-web/scripts/preview-event-studio.mjs'))), import(pathToFileURL(path.join(root, 'faith-hub-site/scripts/preview-event-public.mjs')))]);
    studio = await startEventStudioPreview({ port: 5204, apiOrigin: API, publicOrigin: PUBLIC, demoOrigin: CENTRAL });
    publicPage = await startPublicEventPreview({ port: 5206, apiOrigin: API });
    return { origin: CENTRAL, studioOrigin: STUDIO, publicOrigin: PUBLIC + PAGE, close: async () => { await Promise.all([studio.server.close(), publicPage.server.close(), new Promise(resolve => server.close(resolve))]); } };
  } catch (e) { await studio?.server.close(); await publicPage?.server.close(); server.close(); throw e; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const preview = await startEventsLocalPreview();
  console.log(JSON.stringify({ simulation: 'LOCAL_ONLY', central: preview.origin, studio: preview.studioOrigin, public_page: preview.publicOrigin, payments: 'SIMULATED_NO_REAL_VALUE', persistence: 'memory_only' }));
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, async () => { await preview.close(); process.exit(0); });
}

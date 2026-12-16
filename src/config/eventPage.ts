/** Shared, plain-text event page contract. HTML and arbitrary embeds are never accepted. */
export const EVENT_PAGE_TYPES = ['hero', 'about', 'video', 'agenda', 'gallery', 'tickets', 'location', 'faq', 'footer'] as const;
export type EventPageBlockType = typeof EVENT_PAGE_TYPES[number];
export interface EventPageItem { title?: string; text?: string; image_url?: string; alt?: string; time?: string }
export interface EventPageImage { image_url: string; alt: string }
export const MAX_HERO_IMAGES = 8;
export interface EventPageBlock {
  id: string; type: EventPageBlockType; visible: boolean;
  content: { title?: string; text?: string; image_url?: string; images?: EventPageImage[]; video_url?: string; cta_label?: string; items?: EventPageItem[] };
}
export interface EventPageDocument {
  schema_version: 1;
  theme: { primary_color: string; background_color: string };
  blocks: EventPageBlock[];
}
export function defaultEventPage(event: { title?: string; description?: string; image_url?: string; video_url?: string } = {}): EventPageDocument {
  return {
    schema_version: 1, theme: { primary_color: '#0f766e', background_color: '#f8fafc' },
    blocks: [
      { id: 'hero', type: 'hero', visible: true, content: { title: event.title || 'Vamos viver este encontro', cta_label: 'Quero participar' } },
      { id: 'about', type: 'about', visible: true, content: { title: 'Sobre o encontro', text: event.description || '' } },
      { id: 'video', type: 'video', visible: false, content: { title: 'Conheça o evento', video_url: '' } },
      { id: 'agenda', type: 'agenda', visible: false, content: { title: 'Programação', items: [] } },
      { id: 'gallery', type: 'gallery', visible: false, content: { title: 'Prepare-se para estar conosco', items: [] } },
      { id: 'tickets', type: 'tickets', visible: true, content: { title: 'Garanta sua participação' } },
      { id: 'location', type: 'location', visible: true, content: { title: 'Como chegar', text: '' } },
      { id: 'faq', type: 'faq', visible: false, content: { title: 'Perguntas frequentes', items: [] } },
      { id: 'footer', type: 'footer', visible: true, content: { text: 'Consulte suas compras e acompanhe seus ingressos com segurança.' } },
    ],
  };
}
export function videoEmbedUrl(value: string): string | null {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const host = u.hostname.toLowerCase();
    if (['www.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtube-nocookie.com'].includes(host)) {
      const id = host === 'youtu.be' ? u.pathname.slice(1) : u.searchParams.get('v') || u.pathname.match(/^\/embed\/([\w-]+)$/)?.[1];
      return id && /^[\w-]{11}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : null;
    }
    if (['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'].includes(host)) {
      const id = u.pathname.match(/^\/(?:video\/)?(\d{1,15})$/)?.[1];
      return id ? `https://player.vimeo.com/video/${id}` : null;
    }
  } catch {}
  return null;
}
export function validateEventPage(input: unknown, ownsImage?: (url: string) => boolean): EventPageDocument {
  const fail = (field: string): never => { throw new Error(`Página inválida: ${field}`); };
  const object = (v: any, fields: string[], field: string) => {
    if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !fields.includes(k))) fail(field);
  };
  const text = (v: any, max: number, field: string) => {
    if (typeof v !== 'string' || v.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v) || /<\/?[a-z!][^>]*>/i.test(v)) fail(field);
  };
  const image = (v: any, field: string) => {
    text(v, 2000, field);
    if (!v) return;
    try {
      const u = new URL(v);
      if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash || u.search || /\.svg$/i.test(u.pathname) || (ownsImage && !ownsImage(v))) fail(field);
    } catch { fail(field); }
  };
  if (!input || JSON.stringify(input).length > 64000) fail('tamanho');
  const v = input as EventPageDocument;
  object(v, ['schema_version', 'theme', 'blocks'], 'documento');
  if (v.schema_version !== 1) fail('versão');
  object(v.theme, ['primary_color', 'background_color'], 'tema');
  if (![v.theme.primary_color, v.theme.background_color].every(c => typeof c === 'string' && /^#[\da-f]{6}$/i.test(c))) fail('cores');
  if (!Array.isArray(v.blocks) || v.blocks.length < 1 || v.blocks.length > 20) fail('blocos');
  const ids = new Set();
  for (const b of v.blocks) {
    object(b, ['id', 'type', 'visible', 'content'], 'bloco');
    if (typeof b.id !== 'string' || !/^[a-z0-9_-]{1,60}$/i.test(b.id) || ids.has(b.id)) fail('identificador');
    ids.add(b.id);
    if (!EVENT_PAGE_TYPES.includes(b.type) || typeof b.visible !== 'boolean') fail('tipo/visibilidade');
    object(b.content, ['title', 'text', 'image_url', 'images', 'video_url', 'cta_label', 'items'], 'conteúdo');
    for (const key of ['title', 'text', 'cta_label'] as const) if (b.content[key] !== undefined) text(b.content[key], key === 'text' ? 8000 : 240, key);
    if (b.content.image_url !== undefined) image(b.content.image_url, 'imagem');
    if (b.content.images !== undefined) {
      if (b.type !== 'hero' || !Array.isArray(b.content.images) || b.content.images.length > MAX_HERO_IMAGES) fail('carrossel da capa: use até oito imagens');
      const seen = new Set<string>();
      for (const slide of b.content.images) {
        object(slide, ['image_url', 'alt'], 'imagem da capa');
        if (typeof slide.image_url !== 'string' || !slide.image_url.trim() || seen.has(slide.image_url)) fail('imagem da capa ausente ou repetida');
        image(slide.image_url, 'imagem da capa');
        text(slide.alt, 240, 'descrição da imagem da capa');
        seen.add(slide.image_url);
      }
    }
    if (b.content.video_url !== undefined) {
      text(b.content.video_url, 2000, 'vídeo');
      if (b.content.video_url && !videoEmbedUrl(b.content.video_url)) fail('provedor de vídeo');
    }
    if (b.content.items !== undefined) {
      if (!Array.isArray(b.content.items) || b.content.items.length > 40) fail('itens');
      for (const item of b.content.items) {
        object(item, ['title', 'text', 'image_url', 'alt', 'time'], 'item');
        for (const key of ['title', 'text', 'alt', 'time'] as const) if (item[key] !== undefined) text(item[key], key === 'text' ? 2000 : 240, key);
        if (item.image_url !== undefined) image(item.image_url, 'imagem do item');
      }
    }
  }
  if (v.blocks.filter(b => b.type === 'tickets').length !== 1 || !v.blocks.some(b => b.type === 'hero' && b.visible)) fail('capa e bloco de inscrições obrigatórios');
  return JSON.parse(JSON.stringify(v));
}
export function eventPublicSlug(title: string, id: string): string {
  const name = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'evento';
  return `${name}-${id.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase()}`;
}

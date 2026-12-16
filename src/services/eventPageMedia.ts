import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { EventPageDocument } from '../config/eventPage';
const s3 = new S3Client({ region: process.env.AWS_REGION || 'us-east-2' });
/** Verify the uploaded object before publication, never by fetching an arbitrary URL. */
export async function validateEventPageMedia(document: EventPageDocument, head = (key: string) => s3.send(new HeadObjectCommand({ Bucket: process.env.S3_MEDIA_BUCKET || 'faith-hub-media-bucket-rafaelsena', Key: key }))) {
  const urls = [...new Set(document.blocks.flatMap(b => [b.content.image_url, ...(b.content.images || []).map(i => i.image_url), ...(b.content.items || []).map(i => i.image_url)]).filter((v): v is string => !!v))];
  if (urls.length > 50) throw new Error('Página inválida: use até 50 imagens por página.');
  for (let i = 0; i < urls.length; i += 5) {
    await Promise.all(urls.slice(i, i + 5).map(async url => {
      const result = await head(decodeURIComponent(new URL(url).pathname.slice(1)));
      if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(result.ContentType || '') || !result.ContentLength || result.ContentLength > 10 * 1024 * 1024) throw new Error('Página inválida: imagem indisponível, inválida ou maior que 10 MB.');
    }));
  }
}

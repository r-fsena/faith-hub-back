import { APIGatewayProxyEvent, APIGatewayProxyResult } from 'aws-lambda';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { v4 as uuidv4 } from 'uuid';
import * as path from 'path';
import { apiResponse, query } from '../db';
import { requireAuth, getAuthenticatedUser, enforceTenant, enforceRole } from '../services/authMiddleware';
import { logSecurityEvent } from '../services/auditLogService';
import { checkRateLimit } from '../services/rateLimiter';

const s3 = new S3Client({
  // The default provider preserves AWS_SESSION_TOKEN for Lambda role credentials.
  // Rebuilding credentials with only accessKeyId/secretAccessKey creates invalid
  // presigned upload URLs whenever AWS issues temporary credentials.
  region: process.env.AWS_REGION || 'us-east-2',
  // The image body arrives later from the browser. Do not pre-sign the checksum
  // of an empty body; S3 still computes and stores the uploaded object's checksum.
  requestChecksumCalculation: 'WHEN_REQUIRED'
});

// Whitelist de tipos MIME e extensões permitidas
const ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
  'video/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav'
];

const FORBIDDEN_EXTENSIONS = [
  '.exe', '.sh', '.bat', '.cmd', '.vbs', '.php', '.phtml',
  '.js', '.ts', '.py', '.rb', '.pl', '.cgi', '.html', '.htm', '.svg'
];

export const getUploadUrl = async (event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> => {
  try {
    // 0. Rate Limiting: Máximo de 15 uploads por minuto por IP
    const rateCheck = await checkRateLimit(event, {
      maxRequests: 15,
      windowSeconds: 60,
      identifierPrefix: 'uploads_presigned'
    });
    if (!rateCheck.allowed) return rateCheck.errorResponse!;

    const auth = await requireAuth(event);
    if ('errorResponse' in auth) return auth.errorResponse;
    const user = auth.user;
    const tenant = enforceTenant(user,event.headers?.['x-organization-id']||event.queryStringParameters?.organization_id);
    if(!tenant.allowed)return tenant.errorResponse!;
    const orgId = tenant.effectiveOrgId;

    const { filename, contentType, target_route, prefix, size } = event.queryStringParameters || {};
    const type = (contentType || 'image/jpeg').toLowerCase();
    const folder = prefix || target_route || 'general';
    if (!/^[a-z0-9][a-z0-9/_-]{0,180}$/i.test(folder) || folder.includes('//')) return apiResponse(400, { message: 'Pasta de upload inválida.' });
    const pageMedia = folder.match(/^events\/([a-z0-9_-]{1,100})$/i);
    if (pageMedia) {
      const role = enforceRole(user, ['SUPERADMIN', 'PASTOR', 'ADMIN', 'LEADER']);
      if (!role.allowed) return role.errorResponse!;
      const { rows } = await query('SELECT campus_id FROM events WHERE organization_id = ? AND id = ?', [orgId, pageMedia[1]]);
      if (!rows.length) return apiResponse(404, { message: 'Evento não encontrado.' });
      if (rows[0].campus_id && !user.isSuperAdmin && !user.campusIds.includes('all') && !user.campusIds.includes(rows[0].campus_id)) return apiResponse(403, { message: 'Sem acesso a esta unidade.' });
      if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(type) || !Number.isSafeInteger(Number(size)) || Number(size) < 1 || Number(size) > 10 * 1024 * 1024) return apiResponse(400, { message: 'Envie uma imagem JPG, PNG, WEBP ou GIF de até 10 MB.' });
    }

    // 1. Validação de MIME Type
    if (!ALLOWED_MIME_TYPES.includes(type)) {
      return apiResponse(400, {
        error: 'INVALID_MIME_TYPE',
        message: `Tipo de arquivo não permitido (${type}). Formatos aceitos: JPG, PNG, WEBP, GIF, PDF, MP4, MP3.`
      });
    }

    // 2. Validação de Extensão
    let ext = filename ? path.extname(filename).toLowerCase() : '';
    if (pageMedia && !({ 'image/jpeg': ['.jpg', '.jpeg'], 'image/png': ['.png'], 'image/webp': ['.webp'], 'image/gif': ['.gif'] } as Record<string, string[]>)[type]?.includes(ext)) return apiResponse(400, { message: 'A extensão não corresponde ao tipo da imagem.' });
    if (ext && FORBIDDEN_EXTENSIONS.includes(ext)) {
      return apiResponse(400, {
        error: 'FORBIDDEN_FILE_EXTENSION',
        message: `Extensão de arquivo proibida por motivos de segurança (${ext}).`
      });
    }

    if (!ext) {
      if (type.includes('png')) ext = '.png';
      else if (type.includes('jpeg') || type.includes('jpg')) ext = '.jpg';
      else if (type.includes('webp')) ext = '.webp';
      else if (type.includes('gif')) ext = '.gif';
      else if (type.includes('pdf')) ext = '.pdf';
      else if (type.includes('mp4')) ext = '.mp4';
      else if (type.includes('mp3') || type.includes('mpeg')) ext = '.mp3';
      else ext = '.bin';
    }

    const bucketName = process.env.S3_MEDIA_BUCKET || 'faith-hub-media-bucket-rafaelsena';
    
    // Isolamento de arquivos no S3 por Tenant / Organização
    const uniqueKey = `${orgId}/${folder}/${uuidv4()}${ext}`;

    const command = new PutObjectCommand({
      Bucket: bucketName,
      Key: uniqueKey,
      ContentType: type,
      ...(pageMedia ? { ContentLength: Number(size) } : {})
    });

    // URL com expiração de 15 minutos (900s)
    const uploadUrl = await getSignedUrl(s3 as any, command, { expiresIn: 900 });
    const finalFileUrl = `https://${bucketName}.s3.${process.env.AWS_REGION || 'us-east-2'}.amazonaws.com/${uniqueKey}`;

    return apiResponse(200, {
      uploadUrl,
      fileUrl: finalFileUrl,
      publicUrl: finalFileUrl,
      expiresInSeconds: 900
    });
  } catch (err: any) {
    console.error('S3 Upload Presigned URL Error:', err);
    return apiResponse(500, { error: 'Erro ao gerar URL segura de upload' });
  }
};

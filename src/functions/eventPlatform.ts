import { APIGatewayProxyEvent } from 'aws-lambda';
import { apiResponse, getConnection, query } from '../db';
import { requireAuth, enforceRole, enforceTenant } from '../services/authMiddleware';
import { eventEnvironment } from '../services/eventFeatureService';
import { logSecurityEvent } from '../services/auditLogService';
import { checkRateLimit } from '../services/rateLimiter';
import { corsPreflight } from './corsPreflight';

export async function eventPlatformHandler(event: APIGatewayProxyEvent) {
  const method=(event.requestContext as any)?.http?.method||event.httpMethod;
  if(method==='OPTIONS')return corsPreflight();
  const auth=await requireAuth(event); if('errorResponse' in auth)return auth.errorResponse;
  const role=enforceRole(auth.user,['SUPERADMIN']);if(!role.allowed)return role.errorResponse!;
  const scope=enforceTenant(auth.user,'global');if(!scope.allowed)return scope.errorResponse!;
  const rate=await checkRateLimit(event,{maxRequests:20,windowSeconds:60,identifierPrefix:'event-platform-policy'});if(!rate.allowed)return rate.errorResponse!;
  const environment=eventEnvironment();
  const dto=(p:any)=>({revision:Number(p?.revision||0),enabled:!!Number(p?.enabled),platform_fee_bps:p?.platform_fee_bps??null,environment,gateway_cost_bearer:'PLATFORM',payout_mode:'MANUAL'});
  const read=async()=>{const {rows}=await query('SELECT revision,enabled,platform_fee_bps FROM event_platform_policies WHERE organization_id = ? AND environment = ?',['global',environment]);return rows[0];};
  try {
    if(method==='GET')return apiResponse(200,{data:dto(await read())},{'Cache-Control':'no-store'});
    if(method!=='PUT')return apiResponse(405,{message:'Operação indisponível.'});
    const body=JSON.parse(event.body||'{}');
    if(!body||typeof body!=='object'||Array.isArray(body)||!Number.isSafeInteger(body.expected_revision)||body.expected_revision<0||typeof body.enabled!=='boolean'||!Number.isInteger(body.platform_fee_bps)||body.platform_fee_bps<0||body.platform_fee_bps>10000||Object.keys(body).some(k=>!['expected_revision','enabled','platform_fee_bps'].includes(k)))return apiResponse(400,{message:'Informe o percentual de 0 a 100% e a revisão atual.'});
    const connection=await getConnection();
    try {
      await connection.beginTransaction();
      await connection.query("INSERT IGNORE INTO event_platform_policies(organization_id,environment) VALUES('global',?)",[environment]);
      const [rows]:any=await connection.query("SELECT revision,enabled,platform_fee_bps FROM event_platform_policies WHERE organization_id = 'global' AND environment = ? FOR UPDATE",[environment]);
      if(Number(rows[0].revision)!==body.expected_revision){await connection.rollback();return apiResponse(409,{message:'A configuração mudou. Atualize antes de salvar.'});}
      await connection.query("UPDATE event_platform_policies SET revision=revision+1,enabled=?,platform_fee_bps=?,updated_by=? WHERE organization_id = 'global' AND environment = ?",[body.enabled?1:0,body.platform_fee_bps,auth.user.userId,environment]);
      await logSecurityEvent({organizationId:'global',user:auth.user,action:'UPDATE_EVENT_COLLECTION_POLICY',resource:'event_platform_policies',resourceId:environment,details:{before:dto(rows[0]),after:{...dto(body),revision:body.expected_revision+1}},event,strict:true,executor:(sql,params)=>connection.query(sql,params)});
      await connection.commit();
    }catch(error){await connection.rollback();throw error;}finally{connection.release();}
    return apiResponse(200,{data:dto(await read())});
  }catch(error){if(error instanceof SyntaxError)return apiResponse(400,{message:'Dados inválidos.'});console.error('Event collection policy failed',{name:(error as Error).name});return apiResponse(503,{message:'Não foi possível consultar ou salvar a configuração.'});}
}

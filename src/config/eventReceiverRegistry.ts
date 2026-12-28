export class EventReceiverRegistryError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
const invalid = (message = 'Confira os dados do recebedor.'): never => { throw new EventReceiverRegistryError(400, 'INVALID_RECIPIENT', message); };
export const recipientId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value);
export type ReceiverRegistryEnvironment = 'development' | 'staging' | 'production';
export interface ReceiverBankAccount { bank_code: string; owner_name: string; owner_document: string; agency: string; account: string; account_digit: string; account_type: 'CHECKING' | 'SAVINGS' }
export interface ReceiverPrivateData { tax_id: string; bank_account: ReceiverBankAccount }
export interface ReceiverInput extends ReceiverPrivateData { organization_id: string; campus_id: string | null; display_name: string; expected_revision: number; authorization_confirmed: true }
export type ReceiverRegistryStatus = 'DRAFT' | 'SUBMITTED';
export interface ReceiverMaskedData {
  tax_id_masked: string;
  bank_account: { bank_code: string; owner_name_masked: string; owner_document_masked: string; agency_masked: string; account_masked: string; account_type: 'CHECKING' | 'SAVINGS' };
}
export interface ReceiverRegistryDto extends ReceiverMaskedData {
  id: string; organization_id: string; campus_id: string | null; environment: string; display_name: string; revision: number;
  status: ReceiverRegistryStatus; provider_status: 'NOT_PROVISIONED'; payouts_enabled: false;
  created_at: string; updated_at: string; submitted_at: string | null;
}
export function strictObject(value: unknown, keys: string[]): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) return invalid();
  return value as Record<string, any>;
}
const text = (value: unknown, max: number, label: string): string => {
  if (typeof value !== 'string' || value.trim().length < 2 || value.trim().length > max || /[\u0000-\u001f\u007f]/.test(value)) return invalid(`Confira ${label}.`);
  return value.trim().normalize('NFC');
};
/** Receita Federal: twelve alphanumeric positions, two numeric DVs; ASCII minus 48 and modulo 11.
 * https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/documentos-tecnicos/cnpj/manual-dv-cnpj.pdf
 */
export function normalizeReceiverCnpj(value: unknown): string {
  if (typeof value !== 'string' || value.length > 24 || !/^[a-zA-Z0-9.\/\-\s]+$/.test(value)) return invalid('Informe um CNPJ válido.');
  const cnpj = value.replace(/[.\/\-\s]/g, '').toUpperCase();
  if (!/^[A-Z0-9]{12}[0-9]{2}$/.test(cnpj) || /^(.)\1{13}$/.test(cnpj)) return invalid('Informe um CNPJ válido.');
  const digit = (prefix: string): number => {
    let weight = 2, sum = 0;
    for (let i = prefix.length - 1; i >= 0; i--) { sum += (prefix.charCodeAt(i) - 48) * weight; weight = weight === 9 ? 2 : weight + 1; }
    const rest = sum % 11; return rest < 2 ? 0 : 11 - rest;
  };
  if (digit(cnpj.slice(0, 12)) !== Number(cnpj[12]) || digit(cnpj.slice(0, 13)) !== Number(cnpj[13])) return invalid('Informe um CNPJ válido.');
  return cnpj;
}
export function normalizeReceiverCampus(value: unknown): string | null {
  if (value === null) return null;
  if (!recipientId(value) || value === 'all' || value === 'global') return invalid('Selecione uma unidade ou o cadastro da organização.');
  return value;
}
export function validateReceiverInput(raw: unknown): ReceiverInput {
  const p = strictObject(raw, ['organization_id', 'campus_id', 'display_name', 'tax_id', 'bank_account', 'expected_revision', 'authorization_confirmed']);
  if (!recipientId(p.organization_id) || p.organization_id === 'global') return invalid('Informe a organização.');
  if (!Number.isSafeInteger(p.expected_revision) || p.expected_revision < 0) return invalid('Informe a revisão atual.');
  if (p.authorization_confirmed !== true) return invalid('Confirme sua autorização para informar os dados do recebedor.');
  const tax = normalizeReceiverCnpj(p.tax_id), b = strictObject(p.bank_account, ['bank_code', 'owner_name', 'owner_document', 'agency', 'account', 'account_digit', 'account_type']);
  const owner = normalizeReceiverCnpj(b.owner_document);
  if (owner !== tax) return invalid('A conta bancária deve pertencer ao mesmo CNPJ do recebedor.');
  if (typeof b.bank_code !== 'string' || !/^\d{3}$/.test(b.bank_code) || b.bank_code === '000') return invalid('Informe o código do banco com três dígitos.');
  if (typeof b.agency !== 'string' || !/^\d{1,6}$/.test(b.agency)) return invalid('Confira a agência.');
  if (typeof b.account !== 'string' || !/^\d{1,20}$/.test(b.account)) return invalid('Confira a conta.');
  if (typeof b.account_digit !== 'string' || !/^[0-9xX]{1,2}$/.test(b.account_digit)) return invalid('Confira o dígito da conta.');
  if (!['CHECKING', 'SAVINGS'].includes(b.account_type)) return invalid('Selecione o tipo de conta.');
  return { organization_id: p.organization_id, campus_id: normalizeReceiverCampus(p.campus_id), display_name: text(p.display_name, 160, 'o nome do recebedor'), tax_id: tax, expected_revision: p.expected_revision, authorization_confirmed: true,
    bank_account: { bank_code: b.bank_code, owner_name: text(b.owner_name, 160, 'o titular da conta'), owner_document: owner, agency: b.agency, account: b.account, account_digit: b.account_digit.toUpperCase(), account_type: b.account_type } };
}
export function maskReceiverData(data: ReceiverPrivateData): ReceiverMaskedData {
  const maskNumber = (s: string) => '••••' + (s.length > 3 ? s.slice(-2) : '');
  const document = '**.***.***/****-' + data.tax_id.slice(-2);
  return { tax_id_masked: document, bank_account: { bank_code: data.bank_account.bank_code, owner_name_masked: data.bank_account.owner_name.slice(0, 1) + '••••', owner_document_masked: document, agency_masked: maskNumber(data.bank_account.agency), account_masked: maskNumber(data.bank_account.account), account_type: data.bank_account.account_type } };
}
export const eventReceiverRegistrySchemaStatements = [
  `CREATE TABLE IF NOT EXISTS event_receiver_registry(organization_id VARCHAR(100) NOT NULL,environment VARCHAR(20) NOT NULL,id VARCHAR(64) NOT NULL,campus_id VARCHAR(64) NULL,display_name VARCHAR(160) NOT NULL,revision INT NOT NULL,status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',encrypted_payload MEDIUMTEXT NOT NULL,masked_json JSON NOT NULL,created_by VARCHAR(128) NOT NULL,updated_by VARCHAR(128) NOT NULL,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),submitted_at DATETIME(3) NULL,PRIMARY KEY(organization_id,environment,id),INDEX idx_event_receiver_scope(organization_id,environment,campus_id,updated_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

// Regras puras da notificação de senha por WhatsApp (sem Deno nem Supabase, testáveis em Vitest).

export const DEFAULT_PUBLIC_APP_URL = 'https://fila.unionworld.com.br';
const encoder = new TextEncoder();

export const toHex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer)).map((byte) => byte.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(text: string) {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

/** HMAC-SHA256 do envelope `timestamp.nonce.corpo`, o mesmo formato validado pelo CRM. */
export async function signEnvelope(secret: string, timestamp: string, nonce: string, body: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${nonce}.${body}`)));
}

/**
 * Celular brasileiro com ou sem 55 e com ou sem o nono dígito, sempre devolvido como 55 + DDD + 9 + 8 dígitos.
 * Fixo e número estrangeiro retornam null: não há WhatsApp para notificar.
 */
export function canonicalMobile(value: string): string | null {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) digits = digits.slice(2);
  if (digits.length !== 10 && digits.length !== 11) return null;
  const ddd = digits.slice(0, 2);
  const local = digits.slice(2);
  if (!/^[1-9][1-9]$/.test(ddd)) return null;
  if (local.length === 9 && local[0] === '9') return `55${ddd}${local}`;
  if (local.length === 8 && /^[6-9]/.test(local)) return `55${ddd}9${local}`;
  return null;
}

/** Endereço público e individual da senha: o mesmo que o QR Code do comprovante usa. */
export function trackingLink(baseUrl: string | undefined, token: string) {
  const base = String(baseUrl || DEFAULT_PUBLIC_APP_URL).trim().replace(/\/+$/, '');
  return `${base}/acompanhar/${token}`;
}

/** Valida a URL pública configurada: HTTPS, sem credenciais, porta, caminho ou consulta. */
export function validPublicBase(value: string | undefined) {
  try {
    const url = new URL(String(value || DEFAULT_PUBLIC_APP_URL));
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && (url.pathname === '/' || url.pathname === '')
      && !url.search && !url.hash;
  } catch { return false; }
}

export const SAFE_REASON = /^[a-z0-9_]{3,80}$/;
const reasonOf = (value: unknown) => (typeof value === 'string' && SAFE_REASON.test(value) ? value : 'delivery_failed');

export type NotificationOutcome = { status: 'sent' | 'not_delivered' | 'pending'; reason: string | null };

/**
 * Traduz a resposta do CRM. Só "enviado" é definitivo como entregue. Resposta duvidosa (rede, tempo
 * esgotado, erro 5xx, envio sem confirmação) vira "pendente": nunca é reenviada sozinha.
 */
export function classifyCrmResponse(httpStatus: number | null, payload: unknown): NotificationOutcome {
  if (httpStatus === null) return { status: 'pending', reason: 'crm_unreachable' };
  const body = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  if (httpStatus >= 500) return { status: 'pending', reason: 'crm_error' };
  if (httpStatus === 401 || httpStatus === 403) return { status: 'not_delivered', reason: 'crm_unauthorized' };
  if (httpStatus >= 400) return { status: 'not_delivered', reason: reasonOf(body.error) };
  if (body.ok !== true) return { status: 'pending', reason: 'crm_error' };
  if (body.delivered === true) return { status: 'sent', reason: null };
  const reason = reasonOf(body.reason);
  return reason === 'pending_confirmation' ? { status: 'pending', reason } : { status: 'not_delivered', reason };
}

import type { Request } from 'express';

/**
 * Origem pública da API (ex.: https://api.exemplo.com.br, sem "/api"), usada
 * para montar links que saem do sistema, como a URL do feed de calendário.
 *
 * Sem `PUBLIC_API_URL`, cai para o host da própria requisição (respeitando
 * `X-Forwarded-Proto`, já que o app confia no primeiro proxy).
 */
export function resolvePublicApiOrigin(req: Pick<Request, 'protocol' | 'get'>): string {
  const configured = process.env.PUBLIC_API_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

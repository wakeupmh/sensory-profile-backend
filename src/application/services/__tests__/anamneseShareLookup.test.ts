/**
 * O share token é credencial: ele nunca pode aparecer na mensagem de um erro
 * 404, porque o ErrorHandler loga a mensagem. A resposta HTTP continua 404 com
 * a mesma mensagem-base ("Anamnese não encontrado(a)").
 */
jest.mock('../../../infrastructure/database/connection', () => ({
  __esModule: true,
  default: { query: jest.fn() },
}));

import { AnamneseService } from '../AnamneseService';
import { AnamneseRepository } from '../../../domain/repositories/AnamneseRepository';
import { AnamneseNotFoundError, NotFoundError } from '../../../infrastructure/utils/errors/CustomErrors';

const SECRET_TOKEN = 'tok-SECRET-abcdefghijklmnopqrstu';

function serviceWith(findByShareToken: AnamneseRepository['findByShareToken']) {
  const repo = { findByShareToken } as unknown as AnamneseRepository;
  return new AnamneseService(repo);
}

describe('AnamneseService.getByShareToken: erro 404 sem o token', () => {
  it('lança AnamneseNotFoundError sem o token na mensagem', async () => {
    const service = serviceWith(jest.fn().mockResolvedValue(null));

    const err = await service.getByShareToken(SECRET_TOKEN).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AnamneseNotFoundError);
    expect(err).toBeInstanceOf(NotFoundError);
    expect((err as NotFoundError).statusCode).toBe(404);
    expect((err as Error).message).not.toContain(SECRET_TOKEN);
    expect((err as Error).message).toBe('Anamnese não encontrado(a)');
  });

  it('o token não vaza nem como causa nem como propriedade do erro', async () => {
    const service = serviceWith(jest.fn().mockResolvedValue(null));

    const err = (await service.getByShareToken(SECRET_TOKEN).catch((e: unknown) => e)) as Error;

    expect(JSON.stringify(err)).not.toContain(SECRET_TOKEN);
    expect(err.stack ?? '').not.toContain(SECRET_TOKEN);
  });

  it('devolve a anamnese quando o token existe', async () => {
    const anamnese = { id: 'a-1' } as never;
    const service = serviceWith(jest.fn().mockResolvedValue(anamnese));

    await expect(service.getByShareToken(SECRET_TOKEN)).resolves.toBe(anamnese);
  });
});

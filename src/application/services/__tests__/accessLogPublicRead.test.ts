/**
 * Leitura por link público: uma linha por leitura, sem ator, com `via`. Se o
 * INSERT falhar, a leitura continua e o aviso não carrega o token.
 */
jest.mock('../../../infrastructure/utils/logger', () => ({
  __esModule: true,
  default: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

import logger from '../../../infrastructure/utils/logger';
import { AccessLogService } from '../AccessLogService';
import { AccessLogCreateInput } from '../../../domain/repositories/AccessLogRepository';

const TOKEN = 'SECRET-TOKEN-0123456789abcdef';
const SHARE_ID = '11111111-2222-4333-8444-555555555555';
const CHILD_ID = '66666666-7777-4888-8999-000000000000';

describe('AccessLogService.recordPublicRead', () => {
  beforeEach(() => jest.clearAllMocks());

  it('grava ator nulo, via public_link, o id do compartilhamento e a criança', async () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const service = new AccessLogService({ record } as never, {} as never);

    await service.recordPublicRead({ resourceType: 'about_shares', resourceId: SHARE_ID, childId: CHILD_ID });

    const input: AccessLogCreateInput = record.mock.calls[0][0];
    expect(input).toEqual({
      actorUserId: null,
      via: 'public_link',
      childId: CHILD_ID,
      resourceType: 'about_shares',
      resourceId: SHARE_ID,
      action: 'read',
    });
  });

  it('falha ao gravar: não lança, avisa em warn e não põe o token no log', async () => {
    const record = jest.fn().mockRejectedValue(new Error('db down'));
    const service = new AccessLogService({ record } as never, {} as never);

    await expect(
      service.recordPublicRead({ resourceType: 'calendar_feeds', resourceId: SHARE_ID, childId: null }),
    ).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
    expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toContain(TOKEN);
  });
});

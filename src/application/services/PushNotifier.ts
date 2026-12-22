import type { PushSubscriptionRepository } from '../../domain/repositories/PushSubscriptionRepository';
import type { UserProfileRepository } from '../../domain/repositories/UserProfileRepository';
import { PushSubscriptionGoneError, WebPushPayload, WebPushService } from '../../infrastructure/push/WebPushService';
import logger from '../../infrastructure/utils/logger';

/** Quem respondeu está esperando a tela de "obrigado": o aviso não a segura. */
const MAX_WAIT_MS = 3000;

export interface Notifier {
  notify(userId: string, payload: WebPushPayload): Promise<void>;
}

/**
 * Aviso imediato para os aparelhos de UMA pessoa que ligou os avisos.
 * Best-effort: nunca lança e nunca demora mais que `MAX_WAIT_MS`. Quem está em
 * "Hoje está difícil" não recebe nada; a novidade espera no Início.
 *
 * O texto aparece na tela de bloqueio: quem chama não põe nome de criança nem
 * conteúdo (mesma regra de `buildDigestPush`).
 */
export class PushNotifier implements Notifier {
  constructor(
    private readonly subscriptions: Pick<PushSubscriptionRepository, 'findByUser' | 'deleteById'>,
    private readonly webPush: Pick<WebPushService, 'send' | 'getPublicKey'>,
    private readonly profiles: Pick<UserProfileRepository, 'findByUserId'>,
  ) {}

  async notify(userId: string, payload: WebPushPayload): Promise<void> {
    if (!this.webPush.getPublicKey()) return;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, MAX_WAIT_MS);
    });
    try {
      await Promise.race([this.deliver(userId, payload), limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async deliver(userId: string, payload: WebPushPayload): Promise<void> {
    try {
      if ((await this.profiles.findByUserId(userId))?.isCalm()) return;
      const subs = await this.subscriptions.findByUser(userId);
      await Promise.all(
        subs.map(async (sub) => {
          try {
            await this.webPush.send(
              { endpoint: sub.getEndpoint(), keys: { p256dh: sub.getP256dhKey(), auth: sub.getAuthKey() } },
              payload,
            );
          } catch (error) {
            if (error instanceof PushSubscriptionGoneError) {
              await this.subscriptions.deleteById(sub.getId());
              return;
            }
            throw error;
          }
        }),
      );
    } catch (error) {
      logger.warn('[PushNotifier] aviso não entregue', {
        userId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

import { UserProfileRepository } from '../../domain/repositories/UserProfileRepository';
import { ReminderNotificationRepository } from '../../domain/repositories/ReminderNotificationRepository';
import { PushSubscriptionRepository } from '../../domain/repositories/PushSubscriptionRepository';
import type { Reminder } from '../../domain/entities/Reminder';
import { PushSubscription } from '../../domain/entities/PushSubscription';
import type { DueTimedReminder, ReminderRepository } from '../../domain/repositories/ReminderRepository';
import { UpcomingReminderService, UpcomingReminderItem } from './UpcomingReminderService';
import { EmailService } from '../../infrastructure/email/EmailService';
import { WebPushService, PushSubscriptionGoneError } from '../../infrastructure/push/WebPushService';
import { renderVelaEmail } from '../../infrastructure/email/velaLayout';
import logger from '../../infrastructure/utils/logger';
import { APP_TIME_ZONE, appDay, formatCalendarDate } from '../../infrastructure/utils/date';

// Reminders due within this window get notified. Matches the default
// "upcoming" horizon the frontend widget shows, so a daily digest run
// catches everything a user would see if they opened the app today.
/**
 * Usuários processados em paralelo. Cada um dispara 8 consultas em paralelo
 * dentro de `getUpcoming`, e o pool tem 10 conexões — então este número é
 * baixo de propósito: o ganho vem de sobrepor as chamadas de rede, não de
 * espremer o banco.
 */
const USER_BATCH_SIZE = 4;

const NOTIFY_WINDOW_DAYS = 3;

/**
 * Quanto atraso um lembrete com hora ainda tolera. Se o agendador ficar fora
 * do ar, avisar uma hora depois ainda ajuda; no dia seguinte, só confunde.
 */
const TIMED_LATE_MS = 2 * 60 * 60 * 1000;

const timeFormatter = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: APP_TIME_ZONE });

export interface ReminderDigestResult {
  usersChecked: number;
  usersNotified: number;
  emailsSent: number;
  emailsFailed: number;
  pushSent: number;
  pushFailed: number;
}

function reminderKey(item: UpcomingReminderItem): string {
  return `${item.source}:${item.type}:${item.id}`;
}

/**
 * Modo "dia difícil": o que continua chegando é só o que é de remédio. O
 * `type` `medication_ending` é o único item derivado de medicação; os
 * lembretes manuais não carregam tipo de remédio, então saem.
 */
export function isMedicationItem(item: UpcomingReminderItem): boolean {
  return item.type === 'medication_ending';
}

/**
 * The calendar day an item falls on. Without a time, dueAt is a calendar day
 * sent as UTC midnight (derived items come from DATE columns, and the app
 * saves a chosen day the same way), so reading it in São Paulo would move it
 * to the day before. With a time it is a real instant: 21:30 on Friday is
 * already Saturday in UTC.
 */
function itemDay(item: UpcomingReminderItem): string {
  return item.hasTime ? appDay(new Date(item.dueAt)) : item.dueAt.slice(0, 10);
}

function formatItemDate(item: UpcomingReminderItem): string {
  const day = formatCalendarDate(itemDay(item));
  return item.hasTime ? `${day}, ${timeFormatter.format(new Date(item.dueAt))}` : day;
}

export function buildDigestEmail(items: UpcomingReminderItem[], dueNow = false): { subject: string; body: string; html: string } {
  const count = items.length === 1 ? '1 lembrete' : `${items.length} lembretes`;
  const subject = dueNow
    ? `Está na hora: ${count}`
    : `Você tem ${count} ${items.length === 1 ? 'próximo' : 'próximos'}`;

  const lines = items
    .slice()
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    .map((item) => `${item.title} — ${formatItemDate(item)}`);

  const frontend = process.env.FRONTEND_URL;
  const { html, text: body } = renderVelaEmail({
    heading: 'Olá!',
    paragraphs: [dueNow ? 'Está na hora do que você pediu para lembrar:' : 'Aqui estão os lembretes que vencem nos próximos dias:'],
    items: lines,
    outro: ['Acesse o app para ver mais detalhes ou marcar como concluído.'],
    button: frontend ? { label: 'Abrir a Vela', url: frontend } : undefined,
    reason:
      'Você recebeu este e-mail porque ativou lembretes por e-mail. Você pode desativá-los a qualquer momento nas preferências de notificação.',
  });

  return { subject, body, html };
}

/**
 * Push vai para a tela de bloqueio, então é genérico de propósito: sem nome de
 * criança, remédio, especialidade ou escola. Quem quer o detalhe abre o app ou
 * lê o e-mail, que vai para a caixa de quem é o dono da conta.
 */
export function buildDigestPush(items: UpcomingReminderItem[], now: Date = new Date()): { title: string; body: string } {
  const count = items.length;
  const noun = count === 1 ? 'lembrete' : 'lembretes';
  return {
    title: 'Vela',
    body: `Você tem ${count} ${noun} ${whenPhrase(items, now)}.`,
  };
}

/** Dia de um item em relação a hoje, em São Paulo: 0 = hoje, 1 = amanhã, etc. */
function dayOffset(item: UpcomingReminderItem, now: Date): number {
  const [today, target] = [appDay(now), itemDay(item)].map((d) => Date.parse(`${d}T00:00:00Z`));
  return Math.round((target - today) / (24 * 60 * 60 * 1000));
}

function whenPhrase(items: UpcomingReminderItem[], now: Date): string {
  const offsets = items.map((item) => dayOffset(item, now));
  if (offsets.every((d) => d <= 0)) return 'para hoje';
  if (offsets.every((d) => d === 1)) return 'para amanhã';
  return 'nos próximos dias';
}

/** Como um aviso se escreve, e a chave que impede de mandá-lo duas vezes. */
interface Notice {
  key: (item: UpcomingReminderItem) => string;
  email: (items: UpcomingReminderItem[]) => { subject: string; body: string; html: string };
  push: (items: UpcomingReminderItem[]) => { title: string; body: string; url?: string };
}

const DIGEST_NOTICE: Notice = { key: reminderKey, email: (items) => buildDigestEmail(items), push: (items) => buildDigestPush(items) };

const TIMED_NOTICE: Notice = {
  key: (item) => `timed:${item.id}:${item.dueAt}`,
  email: (items) => buildDigestEmail(items, true),
  // Tela de bloqueio: a mesma regra do resumo, sem o título.
  push: (items) => ({
    title: 'Vela',
    body: items.length === 1 ? 'Está na hora de um lembrete seu.' : `Está na hora de ${items.length} lembretes seus.`,
  }),
};

function timedItem(r: Reminder): UpcomingReminderItem {
  return {
    source: 'custom',
    type: 'custom',
    id: r.getId(),
    childId: r.getChildId(),
    title: r.getTitle(),
    dueAt: r.getDueAt().toISOString(),
    hasTime: true,
    resourceType: r.getResourceType(),
    resourceId: r.getResourceId(),
  };
}

/**
 * Onde o toque no aviso abre: a lista de lembretes do dono fica no perfil da
 * criança; a de quem recebeu a tarefa ("É comigo"), no Início.
 */
function noticeUrl(entries: DueTimedReminder[], userId: string): string {
  const children = new Set(entries.map(({ reminder }) => reminder.getChildId()));
  const isOwner = entries.every(({ reminder }) => reminder.getUserId() === userId);
  return isOwner && children.size === 1 ? `/children/${[...children][0]}` : '/dashboard';
}

const emptyResult = (): ReminderDigestResult => ({
  usersChecked: 0,
  usersNotified: 0,
  emailsSent: 0,
  emailsFailed: 0,
  pushSent: 0,
  pushFailed: 0,
});

/**
 * Turns the pull-based /api/reminders/upcoming feed into push (email and/or
 * Web Push) notifications. Meant to be run on a schedule (see
 * reminderDigestRoutes.ts) — this service itself has no timer, it just does
 * one pass over eligible users when called.
 */
export class ReminderDigestService {
  constructor(
    private readonly userProfileRepo: UserProfileRepository,
    private readonly notificationRepo: ReminderNotificationRepository,
    private readonly upcomingReminderService: UpcomingReminderService,
    private readonly emailService: EmailService,
    private readonly pushSubscriptionRepo: PushSubscriptionRepository,
    private readonly webPushService: WebPushService,
    private readonly timedReminders?: Pick<ReminderRepository, 'findTimedDue'>,
  ) {}

  async run(): Promise<ReminderDigestResult> {
    const eligibleProfiles = await this.userProfileRepo.findAllEligibleForReminders();
    const pushSubscriptionsByUser = await this.groupPushSubscriptionsByUser();
    // A user with an active push subscription but no known/opted-in email
    // still needs to be walked so their push channel gets a chance to fire.
    const userIds = new Set<string>([
      ...eligibleProfiles.map((p) => p.getUserId()),
      ...pushSubscriptionsByUser.keys(),
    ]);
    const emailByUser = new Map(eligibleProfiles.map((p) => [p.getUserId(), p.getEmail()]));

    const result = emptyResult();
    result.usersChecked = userIds.size;

    // Em lotes, e não um usuário por vez. O relógio desta rotina é dominado
    // por trabalho de REDE — uma chamada ao SES por usuário, ~200ms — que não
    // usa o pool de conexões. Em série, mil usuários levavam minutos numa
    // única requisição HTTP; o agendador desiste em 5 minutos (`--max-time`)
    // enquanto o servidor continua rodando, e o workflow reporta falha de uma
    // execução que na verdade seguiu em frente.
    //
    // O tamanho do lote é modesto de propósito: cada usuário ainda dispara as
    // 8 consultas de `getUpcoming` em paralelo, e o pool tem 10 conexões.
    const ids = [...userIds];
    for (let i = 0; i < ids.length; i += USER_BATCH_SIZE) {
      await Promise.all(
        ids.slice(i, i + USER_BATCH_SIZE).map(async (userId) => {
          try {
            const items = await this.itemsForDigest(userId);
            if (items.length === 0) return;

            let notified = false;

            const email = emailByUser.get(userId);
            if (email) {
              const sent = await this.sendEmailChannel(userId, email, items, result);
              notified = notified || sent;
            }

            const subscriptions = pushSubscriptionsByUser.get(userId) ?? [];
            if (subscriptions.length > 0) {
              const sent = await this.sendPushChannel(userId, subscriptions, items, result);
              notified = notified || sent;
            }

            if (notified) result.usersNotified += 1;
          } catch (error) {
            // Falhar um usuário não pode derrubar a execução inteira: os
            // outros ainda precisam receber.
            logger.error('[ReminderDigestService] failed to process user', {
              userId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }),
      );
    }

    return result;
  }

  /**
   * Lembretes com hora, avisados na hora. O agendador chama a cada minuto; o
   * mesmo lembrete não sai duas vezes porque a chave inclui o horário (e um
   * lembrete adiado ganha uma chave nova). Avisa no celular; quem não tem
   * aparelho ligado, ou não foi alcançado, recebe por e-mail se o deixou ligado.
   */
  async runTimed(now: Date = new Date()): Promise<ReminderDigestResult> {
    const result = emptyResult();
    const due = (await this.timedReminders?.findTimedDue(new Date(now.getTime() - TIMED_LATE_MS), now)) ?? [];
    if (due.length === 0) return result;

    const subscriptions = await this.groupPushSubscriptionsByUser();
    const byUser = new Map<string, DueTimedReminder[]>();
    for (const entry of due) byUser.set(entry.notifyUserId, [...(byUser.get(entry.notifyUserId) ?? []), entry]);
    result.usersChecked = byUser.size;

    for (const [userId, entries] of byUser) {
      try {
        const profile = await this.userProfileRepo.findByUserId(userId);
        // "Hoje está difícil": nada toca. O lembrete segue na lista.
        if (profile?.isCalm()) continue;
        const items = entries.map(({ reminder }) => timedItem(reminder));
        const devices = subscriptions.get(userId) ?? [];
        const notice: Notice = {
          ...TIMED_NOTICE,
          push: (unsent) => ({ ...TIMED_NOTICE.push(unsent), url: noticeUrl(entries, userId) }),
        };
        const failedBefore = result.pushFailed;
        let notified =
          devices.length > 0 && (await this.sendPushChannel(userId, devices, items, result, notice));
        // `false` também quer dizer "já avisei antes": e-mail só para quem o
        // celular não alcançou agora.
        const unreachable = devices.length === 0 || result.pushFailed > failedBefore;
        const email = profile?.isReminderEmailsEnabled() ? profile.getEmail() : null;
        if (unreachable && email) {
          notified = await this.sendEmailChannel(userId, email, items, result, notice);
        }
        if (notified) result.usersNotified += 1;
      } catch (error) {
        logger.error('[ReminderDigestService] failed to send a timed reminder', {
          userId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return result;
  }

  /**
   * O que entra no resumo deste usuário: os próprios lembretes, mais os que
   * outros donos atribuíram a ele. Em modo calmo, só o que é de remédio.
   */
  private async itemsForDigest(userId: string): Promise<UpcomingReminderItem[]> {
    const items = await this.upcomingReminderService.getUpcoming(userId, undefined, NOTIFY_WINDOW_DAYS, {
      includeAssignedToMe: true,
    });
    const profile = await this.userProfileRepo.findByUserId(userId);
    if (!profile?.isCalm()) return items;
    return items.filter(isMedicationItem);
  }

  private async groupPushSubscriptionsByUser(): Promise<Map<string, PushSubscription[]>> {
    const all = await this.pushSubscriptionRepo.findAll();
    const byUser = new Map<string, PushSubscription[]>();
    for (const sub of all) {
      const list = byUser.get(sub.getUserId()) ?? [];
      list.push(sub);
      byUser.set(sub.getUserId(), list);
    }
    return byUser;
  }

  private async sendEmailChannel(
    userId: string,
    email: string,
    items: UpcomingReminderItem[],
    result: ReminderDigestResult,
    notice: Notice = DIGEST_NOTICE,
  ): Promise<boolean> {
    const reserved = new Set(await this.notificationRepo.reserveMany(userId, items.map(notice.key), 'email'));
    const unsent = items.filter((item) => reserved.has(notice.key(item)));
    if (unsent.length === 0) return false;

    const { subject, body, html } = notice.email(unsent);
    try {
      await this.emailService.sendEmail(email, subject, body, html);
      result.emailsSent += 1;
      return true;
    } catch (sendError) {
      // Sending failed after reserving — release so the next run retries
      // these instead of silently losing them forever.
      await this.notificationRepo.releaseMany(userId, unsent.map(notice.key), 'email');
      result.emailsFailed += 1;
      logger.warn('[ReminderDigestService] failed to send digest email', {
        userId,
        error: sendError instanceof Error ? sendError.message : String(sendError),
      });
      return false;
    }
  }

  private async sendPushChannel(
    userId: string,
    subscriptions: PushSubscription[],
    items: UpcomingReminderItem[],
    result: ReminderDigestResult,
    notice: Notice = DIGEST_NOTICE,
  ): Promise<boolean> {
    const reserved = new Set(await this.notificationRepo.reserveMany(userId, items.map(notice.key), 'push'));
    const unsent = items.filter((item) => reserved.has(notice.key(item)));
    if (unsent.length === 0) return false;

    const payload = notice.push(unsent);
    let anySent = false;

    await Promise.all(
      subscriptions.map(async (sub) => {
        try {
          await this.webPushService.send(
            { endpoint: sub.getEndpoint(), keys: { p256dh: sub.getP256dhKey(), auth: sub.getAuthKey() } },
            payload,
          );
          anySent = true;
        } catch (sendError) {
          if (sendError instanceof PushSubscriptionGoneError) {
            await this.pushSubscriptionRepo.deleteById(sub.getId());
            return;
          }
          logger.warn('[ReminderDigestService] failed to send push notification', {
            userId,
            error: sendError instanceof Error ? sendError.message : String(sendError),
          });
        }
      }),
    );

    if (anySent) {
      result.pushSent += 1;
    } else {
      // No device reachable — release so the next run retries instead of losing these forever.
      await this.notificationRepo.releaseMany(userId, unsent.map(notice.key), 'push');
      result.pushFailed += 1;
    }
    return anySent;
  }
}

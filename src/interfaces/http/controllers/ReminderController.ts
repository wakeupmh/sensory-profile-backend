import { Request, Response } from 'express';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import { AuthenticationError } from '../../../infrastructure/utils/errors/CustomErrors';
import logger from '../../../infrastructure/utils/logger';
import { ReminderService } from '../../../application/services/ReminderService';
import { UpcomingReminderService } from '../../../application/services/UpcomingReminderService';
import { ReminderPeopleService } from '../../../application/services/ReminderPeopleService';
import {
  createReminderSchema,
  updateReminderSchema,
  listReminderFiltersSchema,
  upcomingRemindersQuerySchema,
  remindersPeopleQuerySchema,
} from '../validations/reminderValidation';
import { requireUserId } from './controllerUtils';
import { CrudController, crudController } from './crudController';
import { jsonResponse } from '../utils/response';

export class ReminderController extends CrudController {
  constructor(
    service: ReminderService,
    private readonly upcomingService: UpcomingReminderService,
    private readonly peopleService: ReminderPeopleService,
  ) {
    super(
      crudController({
        service,
        label: 'reminder',
        resolveUserId: requireUserId,
        serialize: 'toJSON',
        list: { shape: 'entities', query: listReminderFiltersSchema },
        create: {
          schema: createReminderSchema,
          message: 'Lembrete criado com sucesso',
          toPayload: (parsed) => ({ ...parsed, dueAt: new Date(parsed.dueAt) }),
        },
        update: {
          schema: updateReminderSchema,
          message: 'Lembrete atualizado com sucesso',
          toPayload: (parsed) => ({
            ...parsed,
            dueAt: parsed.dueAt ? new Date(parsed.dueAt) : undefined,
            // A hora anda junto com a data. Um app antigo manda só o dia, e
            // manter `hasTime` faria esse dia virar 21:00 da véspera.
            hasTime: parsed.dueAt ? (parsed.hasTime ?? false) : undefined,
          }),
        },
      }),
    );
  }

  /** Fora do CRUD: outro service, outra janela de tempo, e devolve `{ count }`. */
  getUpcoming = asyncHandler(async (req: Request, res: Response) => {
    const userId = requireUserId(req);
    const { childId, days } = upcomingRemindersQuerySchema.parse(req.query);
    logger.info(`[reminder.upcoming] userId=${userId} days=${days}`);
    const results = await this.upcomingService.getUpcoming(userId, childId, days);
    jsonResponse(res, results, 200, { count: results.length });
  });

  /** "Quem cuida disso": o dono e os cuidadores aceitos, com `isMe` pelo `sub` real. */
  getPeople = asyncHandler(async (req: Request, res: Response) => {
    const { childId } = remindersPeopleQuerySchema.parse(req.query);
    const people = await this.peopleService.listPeople(childId, requireUserId(req), req.userId);
    jsonResponse(res, { people });
  });
}

/**
 * "É comigo": fora do domainRouter de propósito. A lista atravessa donos e
 * precisa ser do `sub` real; a delegação, se vier no cabeçalho, não deve
 * estreitar nem recusar uma lista que não é de criança nenhuma.
 */
export class AssignedReminderController {
  constructor(private readonly service: ReminderService) {}

  list = asyncHandler(async (req: Request, res: Response) => {
    if (!req.userId) throw new AuthenticationError();
    const items = await this.service.listAssignedTo(req.userId);
    const reminders = items.map(({ reminder, childFirstName }) => ({
      ...reminder.toJSON(),
      childFirstName,
    }));
    jsonResponse(res, { reminders });
  });

  markDone = asyncHandler(async (req: Request, res: Response) => {
    if (!req.userId) throw new AuthenticationError();
    await this.service.markAssignedDone(String(req.params.id), req.userId);
    res.status(204).end();
  });
}

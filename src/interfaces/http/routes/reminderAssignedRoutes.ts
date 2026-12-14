import { Router } from 'express';
import { authMiddleware } from '../middleware/authMiddleware';
import pool from '../../../infrastructure/database/connection';

import { AssignedReminderController } from '../controllers/ReminderController';
import { ReminderService } from '../../../application/services/ReminderService';
import { ReminderPeopleService } from '../../../application/services/ReminderPeopleService';
import { PgReminderRepository } from '../../../infrastructure/repositories/PgReminderRepository';

/**
 * `GET /api/reminders/assigned-to-me` — montado em `/api/reminders/assigned-to-me`
 * ANTES de `/api/reminders` (app.ts).
 *
 * Não usa o domainRouter: a lista atravessa donos e não é de criança nenhuma.
 * Com o encadeamento, um cabeçalho `X-Delegate-Child-Id` poderia recusar a
 * requisição (403) ou estreitar o escopo para uma única criança — e a pergunta
 * desta rota é "o que é meu?", não "o que desta criança?".
 */
const reminderService = new ReminderService(
  new PgReminderRepository(),
  new ReminderPeopleService(pool),
);
const controller = new AssignedReminderController(reminderService);

const router = Router();
router.use(authMiddleware);
router.get('/', controller.list);
router.post('/:id/done', controller.markDone);

export default router;

import { Router } from 'express';
import pool from '../../../infrastructure/database/connection';
import { authMiddleware } from '../middleware/authMiddleware';
import { perUserLimiter } from '../middleware/rateLimiters';
import { CalendarFeedService } from '../../../application/services/CalendarFeedService';
import { CalendarFeedController } from '../controllers/CalendarFeedController';
import { accessLogService } from './domainRouter';
import { requireConsent } from '../middleware/consentMiddleware';

const controller = new CalendarFeedController(new CalendarFeedService(pool), accessLogService);

/** Gerenciar o link: autenticado, na conta do titular. Montado em /api/calendar-feed. */
export const calendarFeedApiRouter = Router();
calendarFeedApiRouter.use(authMiddleware);
calendarFeedApiRouter.get('/', controller.get);
calendarFeedApiRouter.post('/', requireConsent, controller.rotate);
calendarFeedApiRouter.delete('/', controller.revoke);

/**
 * O .ics em si: público (o app de calendário não tem sessão). Montado em
 * /calendar. O limite é por IP, já que não há usuário autenticado.
 */
const publicFeedLimiter = perUserLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: 'Muitas leituras deste calendário. Tente novamente em alguns minutos.',
});
export const publicCalendarRouter = Router();
publicCalendarRouter.get('/:file', publicFeedLimiter, controller.publicFeed);

export default calendarFeedApiRouter;

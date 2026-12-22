import express from 'express';
import { Pool } from 'pg';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { rateLimit } from 'express-rate-limit';

import { isRelaxedEnvironment } from './interfaces/http/middleware/rateLimiters';
import pool from './infrastructure/database/connection';
import professionalRoutes, { acceptRouter as professionalAcceptRouter } from './interfaces/http/routes/professionalRoutes';
import caregiverInviteRoutes from './interfaces/http/routes/caregiverInviteRoutes';
import assessmentRoutes from './interfaces/http/routes/assessmentRoutes';
import anamneseRoutes from './interfaces/http/routes/anamneseRoutes';
import draftRoutes from './interfaces/http/routes/draftRoutes';
import childRoutes from './interfaces/http/routes/childRoutes';
import careTeamRoutes from './interfaces/http/routes/careTeamRoutes';
import clinicRoutes from './interfaces/http/routes/clinicRoutes';
import accountRoutes from './interfaces/http/routes/accountRoutes';
import dailyLogRoutes from './interfaces/http/routes/dailyLogRoutes';
import dailyReportRoutes from './interfaces/http/routes/dailyReportRoutes';
import voiceNoteRoutes from './interfaces/http/routes/voiceNoteRoutes';
import therapyRoutes from './interfaces/http/routes/therapyRoutes';
import medicalRoutes from './interfaces/http/routes/medicalRoutes';
import developmentRoutes from './interfaces/http/routes/developmentRoutes';
import educationRoutes from './interfaces/http/routes/educationRoutes';
import consolidatedReportRoutes from './interfaces/http/routes/consolidatedReportRoutes';
import sharedAccessRoutes from './interfaces/http/routes/sharedAccessRoutes';
import sharedChildRoutes from './interfaces/http/routes/sharedChildRoutes';
import sharedNoteRoutes from './interfaces/http/routes/sharedNoteRoutes';
import documentRoutes from './interfaces/http/routes/documentRoutes';
import reminderRoutes from './interfaces/http/routes/reminderRoutes';
import reminderAssignedRoutes from './interfaces/http/routes/reminderAssignedRoutes';
import insuranceDenialRoutes from './interfaces/http/routes/insuranceDenialRoutes';
import goalRoutes from './interfaces/http/routes/goalRoutes';
import learningRoutes from './interfaces/http/routes/learningRoutes';
import aboutRoutes from './interfaces/http/routes/aboutRoutes';
import smartFormTemplateRoutes from './interfaces/http/routes/smartFormTemplateRoutes';
import smartFormRoutes from './interfaces/http/routes/smartFormRoutes';
import smartFormPartRoutes from './interfaces/http/routes/smartFormPartRoutes';
import notificationPreferencesRoutes from './interfaces/http/routes/notificationPreferencesRoutes';
import pushSubscriptionRoutes from './interfaces/http/routes/pushSubscriptionRoutes';
import caregiverCheckInRoutes from './interfaces/http/routes/caregiverCheckInRoutes';
import carerBottleRoutes from './interfaces/http/routes/carerBottleRoutes';
import repliesRoutes from './interfaces/http/routes/repliesRoutes';
import { publicHandoffBottleRoutes } from './interfaces/http/routes/handoffBottleRoutes';
import reminderDigestRoutes from './interfaces/http/routes/reminderDigestRoutes';
import retentionCleanupRoutes from './interfaces/http/routes/retentionCleanupRoutes';
import searchRoutes from './interfaces/http/routes/searchRoutes';
import { calendarFeedApiRouter, publicCalendarRouter } from './interfaces/http/routes/calendarFeedRoutes';
import { readinessHandler } from './interfaces/http/readiness';
import {
  errorHandler,
  notFoundHandler,
  requestIdMiddleware,
  requestLogger,
} from './infrastructure/utils/errors/ErrorHandler';

export function createApp(dbPool: Pool = pool): express.Express {
  const app = express();

  // Trust proxy for accurate IP addresses
  app.set('trust proxy', 1);

  // Request ID and logging middleware (before everything else)
  app.use(requestIdMiddleware);
  app.use(requestLogger);

  // Body parsing middleware
  // Arquivos vão direto para o S3 (URL pré-assinada); JSON grande aqui só
  // amplia o custo de validação. 2mb cobre assinaturas e formulários longos.
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  // Security middleware
  app.use(cors({
    origin: process.env.FRONTEND_URL
      ? [process.env.FRONTEND_URL]
      : process.env.NODE_ENV === 'production'
        ? []
        : ['http://localhost:5173'],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID', 'X-Delegate-Child-Id', 'Idempotency-Key'],
    // A cota de IA e a contagem regressiva do 429 vêm destes cabeçalhos.
    exposedHeaders: ['RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'Retry-After'],
  }));
  app.use(helmet({
    // Ligada por padrão: só um ambiente declaradamente de desenvolvimento a desliga.
    contentSecurityPolicy: isRelaxedEnvironment() ? false : undefined,
    crossOriginEmbedderPolicy: false,
  }));
  app.use(compression());

  // Rate limiting
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 600, // Limit each IP to 600 requests per windowMs (dashboard/consolidated pages fan out to many endpoints per load)
    standardHeaders: true,
    legacyHeaders: false,
    message: () => ({
      success: false,
      error: {
        type: 'RateLimitError',
        message: 'Muitas requisições deste IP. Tente novamente em instantes.',
        statusCode: 429,
        timestamp: new Date().toISOString(),
      },
    }),
    skip: (req) => {
      // Health/readiness checks sempre; e em desenvolvimento/teste, onde o HMR e o
      // StrictMode inflam a contagem. Um NODE_ENV ausente ou errado NÃO
      // desliga mais o limitador.
      return req.path === '/health' || req.path === '/ready' || isRelaxedEnvironment();
    },
  });
  app.use(limiter);

  // Fast liveness check (with optional deep DB probe)
  app.get('/health', async (req, res) => {
    if (req.query.deep === 'true') {
      try {
        await dbPool.query('SELECT 1');
        return res.status(200).json({
          status: 'OK',
          database: 'connected',
          timestamp: new Date().toISOString(),
        });
      } catch {
        return res.status(503).json({
          status: 'ERROR',
          database: 'disconnected',
          timestamp: new Date().toISOString(),
        });
      }
    }

    return res.status(200).json({
      status: 'OK',
      timestamp: new Date().toISOString(),
    });
  });

  // Readiness probe (verifies database connectivity)
  app.get('/ready', readinessHandler(dbPool));

  // API routes
  app.use('/api/professionals', professionalRoutes);
  app.use('/api/professional-invites', professionalAcceptRouter);
  app.use('/api/caregiver-invites', caregiverInviteRoutes);
  app.use('/api/assessments', assessmentRoutes);
  app.use('/api/anamneses', anamneseRoutes);
  app.use('/api/drafts', draftRoutes);
  app.use('/api', careTeamRoutes);
  app.use('/api/clinics', clinicRoutes);
  app.use('/api/children', childRoutes);
  app.use('/api/account', accountRoutes);
  app.use('/api/logs', dailyLogRoutes);
  app.use('/api/daily-reports', dailyReportRoutes);
  app.use('/api/voice-notes', voiceNoteRoutes);
  app.use('/api/therapy', therapyRoutes);
  app.use('/api/medical', medicalRoutes);
  app.use('/api/development', developmentRoutes);
  app.use('/api/education', educationRoutes);
  app.use('/api/consolidated', consolidatedReportRoutes);
  app.use('/api/shared/children', sharedChildRoutes);
  app.use('/api/shared/notes', sharedNoteRoutes);
  app.use('/api/shared', sharedAccessRoutes);
  app.use('/api/documents', documentRoutes);
  // Antes de '/api/reminders': o domainRouter desta casa recusaria/estreitaria a lista "é comigo".
  app.use('/api/reminders/assigned-to-me', reminderAssignedRoutes);
  app.use('/api/reminders', reminderRoutes);
  app.use('/api/insurance-denials', insuranceDenialRoutes);
  app.use('/api/goals', goalRoutes);
  app.use('/api/learnings', learningRoutes);
  app.use('/api/about', aboutRoutes);
  app.use('/api/smart-forms/templates', smartFormTemplateRoutes);
  // Before '/api/smart-forms': its domain chain would ask the public link for a session.
  app.use('/api/smart-forms/parts', smartFormPartRoutes);
  app.use('/api/smart-forms', smartFormRoutes);
  app.use('/api/notifications/preferences', notificationPreferencesRoutes);
  app.use('/api/notifications/push-subscriptions', pushSubscriptionRoutes);
  app.use('/api/system/reminder-digest', reminderDigestRoutes);
  app.use('/api/system/retention-cleanup', retentionCleanupRoutes);
  app.use('/api/search', searchRoutes);
  app.use('/api/me/checkins', caregiverCheckInRoutes);
  app.use('/api/me/bottles', carerBottleRoutes);
  app.use('/api/me/replies', repliesRoutes);
  app.use('/api/handoff-bottles', publicHandoffBottleRoutes);
  app.use('/api/calendar-feed', calendarFeedApiRouter);
  // Público (sem sessão): o link .ics que o app de calendário assina.
  app.use('/calendar', publicCalendarRouter);

  // 404 handler for undefined routes
  app.use(notFoundHandler);

  // Global error handler (must be last)
  app.use(errorHandler);

  return app;
}

import express, { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { AppointmentPrepController } from '../AppointmentPrepController';
import { SharedChildController } from '../SharedChildController';
import { errorHandler } from '../../../../infrastructure/utils/errors/ErrorHandler';
import { NotFoundError } from '../../../../infrastructure/utils/errors/CustomErrors';
import { ChildShareScope } from '../../../../domain/entities/ChildShare';

const CHILD = '22222222-2222-4222-8222-222222222222';
const APPT = '33333333-3333-4333-8333-333333333333';
const Q1 = '55555555-5555-4555-8555-555555555555';

function withUser(userId: string | null) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (userId) req.userId = userId;
    next();
  };
}

describe('rotas da família: /medical/appointments/:id/{prep,questions}', () => {
  function build(userId: string | null = 'owner-1') {
    const service = {
      getPrep: jest.fn(async (id: string, uid: string) => {
        if (uid !== 'owner-1') throw new NotFoundError('Consulta médica', id);
        return { appointment: { id }, questions: [], summary: {} };
      }),
      listQuestions: jest.fn().mockResolvedValue([]),
      addQuestion: jest.fn(async () => ({ toJSON: () => ({ id: Q1, text: 'x' }) })),
      updateQuestion: jest.fn(async () => ({ toJSON: () => ({ id: Q1 }) })),
      removeQuestion: jest.fn().mockResolvedValue(undefined),
    };
    const c = new AppointmentPrepController(service as never);
    const app = express();
    app.use(express.json());
    app.use(withUser(userId));
    app.get('/a/:id/prep', c.getPrep);
    app.get('/a/:id/questions', c.listQuestions);
    app.post('/a/:id/questions', c.addQuestion);
    app.patch('/a/:id/questions/:questionId', c.updateQuestion);
    app.delete('/a/:id/questions/:questionId', c.removeQuestion);
    app.use(errorHandler);
    return { app, service };
  }

  it('dono recebe o preparo', async () => {
    const { app } = build();
    const res = await request(app).get(`/a/${APPT}/prep`);
    expect(res.status).toBe(200);
  });

  it('outra conta recebe 404 (não confirma que existe)', async () => {
    const { app } = build('intruso');
    const res = await request(app).get(`/a/${APPT}/prep`);
    expect(res.status).toBe(404);
  });

  it('sem sessão é recusado', async () => {
    const { app, service } = build(null);
    const res = await request(app).get(`/a/${APPT}/prep`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(service.getPrep).not.toHaveBeenCalled();
  });

  it('id inválido é 400', async () => {
    const { app } = build();
    expect((await request(app).get('/a/nao-uuid/prep')).status).toBe(400);
    expect((await request(app).delete(`/a/${APPT}/questions/nao-uuid`)).status).toBe(400);
  });

  it('valida o corpo e repassa ao serviço', async () => {
    const { app, service } = build();
    expect((await request(app).post(`/a/${APPT}/questions`).send({ text: '   ' })).status).toBe(400);
    const ok = await request(app).post(`/a/${APPT}/questions`).send({ text: ' Dose? ' });
    expect(ok.status).toBe(201);
    expect(service.addQuestion).toHaveBeenCalledWith(APPT, { text: 'Dose?' }, 'owner-1');
    expect((await request(app).patch(`/a/${APPT}/questions/${Q1}`).send({})).status).toBe(400);
    expect((await request(app).patch(`/a/${APPT}/questions/${Q1}`).send({ userId: 'x' })).status).toBe(400);
    expect((await request(app).patch(`/a/${APPT}/questions/${Q1}`).send({ asked: true })).status).toBe(200);
    expect((await request(app).delete(`/a/${APPT}/questions/${Q1}`)).status).toBe(204);
  });
});

describe('rota do profissional: /shared/children/:childId/appointments/:appointmentId/prep', () => {
  function build(scopes: ChildShareScope[]) {
    const prep = { getPrepForSharedProfessional: jest.fn().mockResolvedValue({ ok: true }) };
    const childShareRepo = {
      hasScope: jest.fn(async (_c: string, _p: string[], s: ChildShareScope) => scopes.includes(s)),
      resolveAccessProfessionalId: jest.fn().mockResolvedValue('prof-1'),
    };
    const accessLog = { record: jest.fn().mockResolvedValue(undefined) };
    const professionalService = { listMyProfessionalIdentities: jest.fn().mockResolvedValue([{ id: 'prof-1' }]) };
    const c = new SharedChildController(
      professionalService as never, childShareRepo as never, {} as never, accessLog as never, prep,
    );
    const app = express();
    app.use(withUser('pro-user'));
    app.get('/s/:childId/appointments/:appointmentId/prep', c.getAppointmentPrep);
    app.use(errorHandler);
    return { app, prep, accessLog };
  }

  it('sem o escopo medical: 404 e nada é lido nem registrado', async () => {
    const { app, prep, accessLog } = build(['daily_logs', 'therapy']);
    const res = await request(app).get(`/s/${CHILD}/appointments/${APPT}/prep`);
    expect(res.status).toBe(404);
    expect(prep.getPrepForSharedProfessional).not.toHaveBeenCalled();
    expect(accessLog.record).not.toHaveBeenCalled();
  });

  it('só medical: os outros blocos ficam de fora; a leitura é auditada', async () => {
    const { app, prep, accessLog } = build(['medical']);
    const res = await request(app).get(`/s/${CHILD}/appointments/${APPT}/prep`);
    expect(res.status).toBe(200);
    expect(prep.getPrepForSharedProfessional).toHaveBeenCalledWith(CHILD, APPT, {
      logs: false, therapy: false, goals: false, medical: true, assessments: false,
    });
    expect(accessLog.record).toHaveBeenCalledWith(expect.objectContaining({ resourceType: 'child_appointment_prep', childId: CHILD }));
  });

  it('share completo: todos os blocos', async () => {
    const { app, prep } = build(['medical', 'daily_logs', 'therapy', 'development', 'assessments']);
    await request(app).get(`/s/${CHILD}/appointments/${APPT}/prep`);
    expect(prep.getPrepForSharedProfessional.mock.calls[0][2]).toEqual({
      logs: true, therapy: true, goals: true, medical: true, assessments: true,
    });
  });
});

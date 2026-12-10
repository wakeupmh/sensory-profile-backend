import { Request, Response, NextFunction } from 'express';
import { runWithScope } from '../../../infrastructure/database/requestScope';
import { CaregiverShareService } from '../../../application/services/CaregiverShareService';
import { AccessLogService } from '../../../application/services/AccessLogService';
import { AuthorizationError, ValidationError } from '../../../infrastructure/utils/errors/CustomErrors';
import { auditTargetFromPath } from './auditTarget';
import { UUID_REGEX } from '../controllers/controllerUtils';

declare global {
  namespace Express {
    interface Request {
      /**
       * Set only when the caller explicitly delegated via the
       * X-Delegate-Child-Id header and the delegation was verified. When
       * present, requireUserId(req) returns this instead of req.userId so
       * every existing controller transparently operates on the child
       * owner's data without being rewritten.
       */
      effectiveUserId?: string;
      /**
       * The childId the caller delegated for (i.e. the literal value of the
       * X-Delegate-Child-Id header, once verified). Distinct from
       * effectiveUserId: this is what scopes delegation to ONE child even
       * when the owner has several — effectiveUserId alone would otherwise
       * let a caregiver granted access to child A read/write child B just by
       * putting B's id in a request, since every domain query is scoped by
       * user_id (the owner), not child_id.
       */
      delegatedChildId?: string;
    }
  }
}

/**
 * Este middleware é montado com `router.use`, e numa camada `use` do Express o
 * `req.params` está **vazio** — ele só é preenchido quando a camada de *rota*
 * casa. Ou seja: ler `req.params.childId` aqui nunca funcionou em produção, e
 * toda rota `/api/children/:childId/...` passava sem verificação nenhuma.
 * (O teste que cobria esse caminho montava `params` à mão num req falso, uma
 * forma que o runtime nunca produz — por isso passava.)
 *
 * A URL, essa sim, está disponível. `/api/children/<uuid>/...` é a única forma
 * de rota em que um segmento identifica uma criança, então é o que se lê aqui.
 */
function childIdFromPath(req: Request): string | undefined {
  const segments = `${req.baseUrl}${req.path}`.split('/').filter(Boolean);
  const childrenAt = segments.indexOf('children');
  if (childrenAt === -1) return undefined;
  const candidate = segments[childrenAt + 1];
  return candidate && UUID_REGEX.test(candidate) ? candidate : undefined;
}

function extractRequestedChildIds(req: Request): string[] {
  const ids: string[] = [];
  const fromPath = childIdFromPath(req);
  if (fromPath) ids.push(fromPath);
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    if (typeof req.body.childId === 'string') ids.push(req.body.childId);
    if (
      req.body.child &&
      typeof req.body.child === 'object' &&
      !Array.isArray(req.body.child) &&
      typeof req.body.child.id === 'string'
    ) {
      ids.push(req.body.child.id);
    }
  }
  if (typeof req.query.childId === 'string') ids.push(req.query.childId);
  return ids;
}

/**
 * Opt-in co-caregiver delegation. A caregiver who is NOT the literal owner
 * of a child (children.user_id) can act on that child's data by sending
 * `X-Delegate-Child-Id: <childId>` on the request. The header is resolved
 * against caregiver_shares; if the caller has no accepted relationship to
 * that child, the request is rejected outright (fail closed) rather than
 * silently falling back to the caller's own — likely empty — data, since
 * they explicitly asked to act on a specific child's behalf.
 *
 * Requests that never send the header are completely unaffected — this is
 * purely additive to the existing single-owner model.
 *
 * Scope enforcement: resolving effectiveUserId alone is not enough — an
 * owner can have several children, and every domain query is scoped by
 * user_id, not child_id. Without an extra check, a caregiver granted access
 * to child A could put child B's id (the same owner's other child) in the
 * request body/query/params and read or write B's data, which they were
 * never granted. This middleware rejects (403) any request whose explicit
 * `childId` (body, body.child.id, query, or :childId route param) does not match
 * the delegated one. Routes that reference "a child" via some other field name
 * (e.g. a resource's own :id) are not covered by this generic check and
 * need their own explicit guard — see ChildController for the one place
 * (`/api/children/:id`) where that applies today.
 *
 * Every delegated request (read or write) is also recorded to access_logs
 * under the caregiver's real userId (not the owner's), so the owner's audit
 * trail reflects who actually acted, not just whose data was touched.
 */
export function createDelegationMiddleware(
  caregiverShareService: CaregiverShareService,
  accessLogService: AccessLogService,
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const childId = req.header('X-Delegate-Child-Id');
    if (!childId) return next();

    if (!UUID_REGEX.test(childId)) {
      return next(new ValidationError('Cabeçalho X-Delegate-Child-Id inválido'));
    }
    if (!req.userId) return next(new AuthorizationError());

    try {
      const ownerUserId = await caregiverShareService.resolveEffectiveOwner(childId, req.userId);
      if (!ownerUserId) {
        return next(new AuthorizationError('Você não tem vínculo de cuidador com esta criança'));
      }

      const requestedChildIds = extractRequestedChildIds(req);
      if (requestedChildIds.some((id) => id !== childId)) {
        return next(new AuthorizationError('O acesso delegado não cobre esta criança'));
      }
      const requestedChildId = requestedChildIds[0];

      req.effectiveUserId = ownerUserId;
      req.delegatedChildId = childId;

      // Falha fechada. Toda consulta do domínio é escopada por `user_id`, e
      // sob delegação esse `user_id` é o do DONO — então uma requisição que
      // não nomeia criança nenhuma (`GET /api/logs` sem `childId`, que é um
      // filtro opcional) devolvia a conta inteira do dono, não só a criança
      // delegada. Preencher o filtro com a criança delegada mantém as telas
      // de lista funcionando e fecha o vazamento na origem.
      if (!requestedChildId) {
        if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE') {
          req.query.childId = childId;
        } else if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
          req.body.childId = childId;
        }
      }

      const actorUserId = req.userId;
      res.on('finish', () => {
        if (res.statusCode >= 400) return; // don't log rejected/failed requests
        const target = auditTargetFromPath(req);
        void accessLogService.record({
          actorUserId,
          childId,
          resourceType: target.resourceType,
          resourceId: target.resourceId,
          action: ['GET', 'HEAD'].includes(req.method) ? 'read' : 'write',
        });
      });

      // O resto da requisição corre dentro do escopo, então TODA consulta
      // construída por `buildWhere`/`scopedById` daqui em diante já sai
      // restrita a esta criança — inclusive as que endereçam um registro pelo
      // próprio id, que o filtro de `childId` acima não alcança.
      return runWithScope({ restrictedToChildId: childId }, () => next());
    } catch (error) {
      return next(error);
    }
  };
}

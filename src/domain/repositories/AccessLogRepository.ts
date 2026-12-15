import { AccessLog, AccessLogAction, AccessLogVia } from '../entities/AccessLog';

export interface AccessLogCreateInput {
  /** Null só junto com `via` (leitura por link público). */
  actorUserId: string | null;
  via?: AccessLogVia | null;
  professionalId?: string | null;
  childId?: string | null;
  resourceType: string;
  resourceId?: string | null;
  action: AccessLogAction;
}

export interface AccessLogListResult {
  data: AccessLog[];
  total: number;
  page: number;
  limit: number;
}

export interface AccessLogRepository {
  record(input: AccessLogCreateInput): Promise<void>;
  listForChild(childId: string, page: number, limit: number): Promise<AccessLogListResult>;
}

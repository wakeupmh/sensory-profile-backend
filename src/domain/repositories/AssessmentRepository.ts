import type { PoolClient } from 'pg';
import { Assessment } from '../entities/Assessment';

export interface AssessmentWithRelations extends Assessment {
  childName?: string;
  childBirthDate?: string;
  childGender?: string;
  childOtherInfo?: string;
  childAge?: number;
  examinerName?: string;
  examinerProfession?: string;
  examinerContact?: string;
  caregiverName?: string;
  caregiverRelationship?: string;
  caregiverContact?: string;
}

export interface AssessmentQueryOptions {
  page?: number;
  limit?: number;
  childId?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
}

export interface AssessmentRepository {
  findAll(userId: string, options?: AssessmentQueryOptions): Promise<PaginatedResult<Assessment>>;
  findById(id: string, userId: string): Promise<Assessment | null>;
  findOwnedById(id: string, userId: string): Promise<Assessment | null>;
  /**
   * Fetch by id with no ownership filter. Use only on paths that have already
   * authorized the caller via another channel (e.g. share grant to a
   * professional). Includes the joined child / examiner / caregiver columns
   * exposed by the normal findById path.
   */
  findByIdAnyOwner(id: string): Promise<Assessment | null>;
  save(assessment: Assessment, userId: string, client?: PoolClient): Promise<Assessment>;
  update(assessment: Assessment, userId: string, client?: PoolClient): Promise<Assessment>;
  delete(id: string, userId: string, client?: PoolClient): Promise<void>;
}

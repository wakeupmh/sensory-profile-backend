import {
  Learning,
  LearningCategory,
  LearningOutcome,
  LearningSourceType,
  LearningStatus,
} from '../entities/Learning';

export interface LearningCreateInput {
  id: string;
  userId: string;
  /** Ver LearningProps.authorUserId — omitido/undefined vira NULL no repositório. */
  authorUserId?: string | null;
  childId: string;
  category: LearningCategory;
  outcome?: LearningOutcome;
  status?: LearningStatus;
  sourceType?: LearningSourceType;
  sourceId?: string | null;
  title: string;
  summary: string;
  context?: string | null;
  actionTaken?: string | null;
  tags?: string[];
  confidence?: number | null;
  learnedAt: Date;
}

export interface LearningUpdateInput {
  category?: LearningCategory;
  outcome?: LearningOutcome;
  status?: LearningStatus;
  sourceType?: LearningSourceType;
  sourceId?: string | null;
  title?: string;
  summary?: string;
  context?: string | null;
  actionTaken?: string | null;
  tags?: string[];
  confidence?: number | null;
  learnedAt?: Date;
}

export interface LearningFilters {
  childId?: string;
  category?: LearningCategory;
  outcome?: LearningOutcome;
  status?: LearningStatus;
  sourceType?: LearningSourceType;
  search?: string;
  from?: Date | string;
  to?: Date | string;
  page?: number;
  limit?: number;
}

export interface PaginatedLearnings {
  data: Learning[];
  total: number;
  page: number;
  limit: number;
}

export interface LearningRepository {
  save(input: LearningCreateInput): Promise<Learning>;
  findById(id: string, userId: string): Promise<Learning | null>;
  findAllByUser(userId: string, filters?: LearningFilters): Promise<PaginatedLearnings>;
  update(id: string, userId: string, input: LearningUpdateInput): Promise<Learning | null>;
  delete(id: string, userId: string): Promise<boolean>;
  recordApplication(id: string, userId: string): Promise<Learning | null>;
}

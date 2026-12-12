import { Entity } from './Entity';

export const LEARNING_CATEGORIES = [
  'sensory',
  'behavior',
  'communication',
  'routine',
  'therapy',
  'school',
  'medical',
  'factory',
  'other',
] as const;
export type LearningCategory = (typeof LEARNING_CATEGORIES)[number];

export const LEARNING_OUTCOMES = [
  'effective',
  'ineffective',
  'neutral',
  'hypothesis',
] as const;
export type LearningOutcome = (typeof LEARNING_OUTCOMES)[number];

export const LEARNING_STATUSES = ['active', 'archived'] as const;
export type LearningStatus = (typeof LEARNING_STATUSES)[number];

export const LEARNING_SOURCE_TYPES = [
  'manual',
  'daily_log',
  'therapy_session',
  'daily_report',
  'ai_extracted',
  'system',
] as const;
export type LearningSourceType = (typeof LEARNING_SOURCE_TYPES)[number];

export interface LearningProps {
  id: string;
  userId: string;
  /** `sub` de quem escreveu, quando difere do dono (`userId`). NULL = dono. */
  authorUserId: string | null;
  childId: string;
  category: LearningCategory;
  outcome: LearningOutcome;
  status: LearningStatus;
  sourceType: LearningSourceType;
  sourceId: string | null;
  title: string;
  summary: string;
  context: string | null;
  actionTaken: string | null;
  tags: string[];
  confidence: number | null;
  appliedCount: number;
  lastAppliedAt: Date | null;
  learnedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export class Learning extends Entity<LearningProps> {
  getId(): string { return this.props.id; }
  getUserId(): string { return this.props.userId; }
  getAuthorUserId(): string | null { return this.props.authorUserId; }
  getChildId(): string { return this.props.childId; }
  getCategory(): LearningCategory { return this.props.category; }
  getOutcome(): LearningOutcome { return this.props.outcome; }
  getStatus(): LearningStatus { return this.props.status; }
  getSourceType(): LearningSourceType { return this.props.sourceType; }
  getSourceId(): string | null { return this.props.sourceId; }
  getTitle(): string { return this.props.title; }
  getSummary(): string { return this.props.summary; }
  getContext(): string | null { return this.props.context; }
  getActionTaken(): string | null { return this.props.actionTaken; }
  getTags(): string[] { return this.props.tags; }
  getConfidence(): number | null { return this.props.confidence; }
  getAppliedCount(): number { return this.props.appliedCount; }
  getLastAppliedAt(): Date | null { return this.props.lastAppliedAt; }
  getLearnedAt(): Date { return this.props.learnedAt; }
  getCreatedAt(): Date { return this.props.createdAt; }
  getUpdatedAt(): Date { return this.props.updatedAt; }
}

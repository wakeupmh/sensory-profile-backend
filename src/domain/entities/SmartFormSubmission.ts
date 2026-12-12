import { Entity } from './Entity';
import type { VelaPrefillKey } from './SmartFormTemplate';

export const SMART_FORM_SUBMISSION_STATUSES = ['draft', 'completed'] as const;
export type SmartFormSubmissionStatus = (typeof SMART_FORM_SUBMISSION_STATUSES)[number];

export type SmartFormAnswerValue = string | string[] | number | boolean | null;

export interface SmartFormPrefillEntry {
  prefillKey: VelaPrefillKey;
  sourceLabel: string;
  verified: boolean;
}

export interface SmartFormLayoutOverride {
  dx?: number;
  dy?: number;
  fontScale?: number;
  page?: number;
}

export interface SmartFormSubmissionProps {
  id: string;
  templateId: string;
  childId: string;
  userId: string;
  /** `sub` de quem escreveu, quando difere do dono (`userId`). NULL = dono. */
  authorUserId: string | null;
  title: string;
  answersJson: Record<string, SmartFormAnswerValue>;
  prefillMetaJson: Record<string, SmartFormPrefillEntry>;
  layoutOverridesJson: Record<string, SmartFormLayoutOverride>;
  currentStep: number;
  status: SmartFormSubmissionStatus;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export class SmartFormSubmission extends Entity<SmartFormSubmissionProps> {
  getId(): string { return this.props.id; }
  getTemplateId(): string { return this.props.templateId; }
  getChildId(): string { return this.props.childId; }
  getUserId(): string { return this.props.userId; }
  getAuthorUserId(): string | null { return this.props.authorUserId; }
  getTitle(): string { return this.props.title; }
  getAnswersJson(): Record<string, SmartFormAnswerValue> { return this.props.answersJson; }
  getPrefillMetaJson(): Record<string, SmartFormPrefillEntry> { return this.props.prefillMetaJson; }
  getLayoutOverridesJson(): Record<string, SmartFormLayoutOverride> { return this.props.layoutOverridesJson; }
  getCurrentStep(): number { return this.props.currentStep; }
  getStatus(): SmartFormSubmissionStatus { return this.props.status; }
  getCompletedAt(): Date | null { return this.props.completedAt; }
  getCreatedAt(): Date { return this.props.createdAt; }
  getUpdatedAt(): Date { return this.props.updatedAt; }
}

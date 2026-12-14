import { InsuranceDenial, InsuranceDenialStatus } from '../../domain/entities/InsuranceDenial';
import {
  InsuranceDenialRepository,
  InsuranceDenialCreateInput,
  InsuranceDenialUpdateInput,
  InsuranceDenialFilters,
} from '../../domain/repositories/InsuranceDenialRepository';
import { BaseDomainService } from './BaseDomainService';

export interface CreateInsuranceDenialPayload {
  childId: string;
  deniedOn: string;
  item: string;
  insurer?: string | null;
  protocol?: string | null;
  reason?: string | null;
  status?: InsuranceDenialStatus;
  notes?: string | null;
}

export class InsuranceDenialService extends BaseDomainService<
  InsuranceDenial,
  InsuranceDenialCreateInput,
  InsuranceDenialUpdateInput,
  CreateInsuranceDenialPayload,
  InsuranceDenialUpdateInput,
  InsuranceDenialFilters
> {
  constructor(repo: InsuranceDenialRepository) {
    super(repo, 'Negativa não encontrada');
  }
}

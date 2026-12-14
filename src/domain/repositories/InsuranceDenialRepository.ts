import { InsuranceDenial, InsuranceDenialStatus } from '../entities/InsuranceDenial';

export interface InsuranceDenialCreateInput {
  id: string;
  userId: string;
  /** Ver InsuranceDenialProps.authorUserId — omitido/undefined vira NULL no repositório. */
  authorUserId?: string | null;
  childId: string;
  deniedOn: string;
  item: string;
  insurer?: string | null;
  protocol?: string | null;
  reason?: string | null;
  status?: InsuranceDenialStatus;
  notes?: string | null;
}

export interface InsuranceDenialUpdateInput {
  deniedOn?: string;
  item?: string;
  insurer?: string | null;
  protocol?: string | null;
  reason?: string | null;
  status?: InsuranceDenialStatus;
  notes?: string | null;
}

export interface InsuranceDenialFilters {
  childId?: string;
}

export interface InsuranceDenialRepository {
  save(input: InsuranceDenialCreateInput): Promise<InsuranceDenial>;
  findById(id: string, userId: string): Promise<InsuranceDenial | null>;
  findAllByUser(userId: string, filters: InsuranceDenialFilters): Promise<InsuranceDenial[]>;
  update(id: string, userId: string, input: InsuranceDenialUpdateInput): Promise<InsuranceDenial | null>;
  delete(id: string, userId: string): Promise<boolean>;
}

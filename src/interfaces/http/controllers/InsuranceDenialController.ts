import { InsuranceDenialService } from '../../../application/services/InsuranceDenialService';
import {
  createInsuranceDenialSchema,
  updateInsuranceDenialSchema,
  listInsuranceDenialFiltersSchema,
} from '../validations/insuranceDenialValidation';
import { requireUserId } from './controllerUtils';
import { CrudController, crudController } from './crudController';

export class InsuranceDenialController extends CrudController {
  constructor(service: InsuranceDenialService) {
    super(
      crudController({
        service,
        label: 'insuranceDenial',
        resolveUserId: requireUserId,
        serialize: 'toJSON',
        list: { shape: 'entities', query: listInsuranceDenialFiltersSchema },
        create: { schema: createInsuranceDenialSchema, message: 'Negativa registrada com sucesso' },
        update: { schema: updateInsuranceDenialSchema, message: 'Negativa atualizada com sucesso' },
      }),
    );
  }
}

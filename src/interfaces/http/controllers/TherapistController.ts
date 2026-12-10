import { TherapistService } from '../../../application/services/TherapistService';
import { createTherapistSchema, updateTherapistSchema } from '../validations/therapistValidation';
import { requireOwnUserId, requireUserId } from './controllerUtils';
import { CrudController, crudController } from './crudController';

export class TherapistController extends CrudController {
  constructor(service: TherapistService) {
    const baseConfig = {
      service,
      label: 'therapist',
      // O service de terapeuta devolve DTO, não entidade: nada de `toJSON()`.
      serialize: 'raw' as const,
      list: { shape: 'raw' as const },
      create: { schema: createTherapistSchema, message: 'Terapeuta criado com sucesso' },
      update: { schema: updateTherapistSchema, message: 'Terapeuta atualizado com sucesso' },
    };
    const readHandlers = crudController({ ...baseConfig, resolveUserId: requireUserId });
    const writeHandlers = crudController({ ...baseConfig, resolveUserId: requireOwnUserId });
    super({
      list: readHandlers.list,
      getById: readHandlers.getById,
      create: writeHandlers.create,
      update: writeHandlers.update,
      remove: writeHandlers.remove,
    });
  }
}

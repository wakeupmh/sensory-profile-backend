import { domainRouter } from './domainRouter';
import { InsuranceDenialController } from '../controllers/InsuranceDenialController';
import { InsuranceDenialService } from '../../../application/services/InsuranceDenialService';
import { PgInsuranceDenialRepository } from '../../../infrastructure/repositories/PgInsuranceDenialRepository';

const insuranceDenialService = new InsuranceDenialService(new PgInsuranceDenialRepository());
const insuranceDenialController = new InsuranceDenialController(insuranceDenialService);

const router = domainRouter();

router.get('/', insuranceDenialController.list.bind(insuranceDenialController));
router.post('/', insuranceDenialController.create.bind(insuranceDenialController));
router.get('/:id', insuranceDenialController.getById.bind(insuranceDenialController));
router.patch('/:id', insuranceDenialController.update.bind(insuranceDenialController));
router.delete('/:id', insuranceDenialController.remove.bind(insuranceDenialController));

export default router;

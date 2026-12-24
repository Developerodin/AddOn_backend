import express from 'express';
import auth from '../../middlewares/auth.js';
import validate from '../../middlewares/validate.js';
import * as containersMasterValidation from '../../validations/containersMaster.validation.js';
import * as containersMasterController from '../../controllers/production/containersMaster.controller.js';

const router = express.Router();

router
  .route('/naming-patterns')
  .get(auth(), validate(containersMasterValidation.getContainerNamingPatterns), containersMasterController.getContainerNamingPatterns);

router
  .route('/bulk')
  .post(auth(), validate(containersMasterValidation.bulkCreateContainersMaster), containersMasterController.bulkCreateContainersMaster);

router
  .route('/')
  .post(auth(), validate(containersMasterValidation.createContainersMaster), containersMasterController.createContainersMaster)
  .get(auth(), validate(containersMasterValidation.getContainersMasters), containersMasterController.getContainersMasters);

router
  .route('/reset-active')
  .post(auth(), validate(containersMasterValidation.resetAllActive), containersMasterController.resetAllActive);

router
  .route('/movements')
  .get(auth(), validate(containersMasterValidation.getContainerMovements), containersMasterController.getContainerMovements);

router
  .route('/movements/recover')
  .get(
    auth(),
    validate(containersMasterValidation.recoverArticleContainerHistory),
    containersMasterController.recoverArticleContainerHistory
  );

router
  .route('/barcode/:barcode/clear-active')
  .patch(auth(), validate(containersMasterValidation.clearActiveByBarcode), containersMasterController.clearActiveByBarcode);

router
  .route('/barcode/:barcode/accept')
  .post(auth(), validate(containersMasterValidation.acceptContainerByBarcode), containersMasterController.acceptContainerByBarcode);

router
  .route('/barcode/:barcode/with-articles')
  .get(auth(), validate(containersMasterValidation.getContainerByBarcode), containersMasterController.getContainerWithArticlesByBarcode);

router
  .route('/barcode/:barcode')
  .get(auth(), validate(containersMasterValidation.getContainerByBarcode), containersMasterController.getContainerByBarcode)
  .patch(auth(), validate(containersMasterValidation.updateContainerByBarcode), containersMasterController.updateContainerByBarcode);

router
  .route('/floors/upcoming-summary')
  .get(
    auth(),
    validate(containersMasterValidation.getUpcomingFloorSummary),
    containersMasterController.getUpcomingFloorSummary
  );

/** All containers for a floor (activeFloor / linking) with articles + quantities per container */
router
  .route('/by-floor/:activeFloor/with-articles')
  .get(
    auth(),
    validate(containersMasterValidation.getContainersByFloorWithArticles),
    containersMasterController.getContainersByFloorWithArticles
  );

router
  .route('/:containerId/with-articles')
  .get(auth(), validate(containersMasterValidation.getContainersMaster), containersMasterController.getContainerWithArticles);

router
  .route('/:containerId')
  .get(auth(), validate(containersMasterValidation.getContainersMaster), containersMasterController.getContainersMaster)
  .patch(auth(), validate(containersMasterValidation.updateContainersMaster), containersMasterController.updateContainersMaster)
  .delete(auth(), validate(containersMasterValidation.deleteContainersMaster), containersMasterController.deleteContainersMaster);

export default router;

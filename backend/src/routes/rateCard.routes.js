const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const rateCardController = require('../controllers/rateCard.controller');
const { authorize } = require('../middleware/authorize.middleware');

router.use(authController.protect);

router.get('/', authorize('MANAGE_RATE_CARDS'), rateCardController.listRateCards);
router.post('/', authorize('MANAGE_RATE_CARDS'), rateCardController.createRateCard);
router.post('/import', authorize('MANAGE_RATE_CARDS'), rateCardController.importRateCard);

router.get('/:id', authorize('MANAGE_RATE_CARDS'), rateCardController.getRateCard);
router.put('/:id', authorize('MANAGE_RATE_CARDS'), rateCardController.updateRateCard);
router.post('/:id/publish', authorize('MANAGE_RATE_CARDS'), rateCardController.publishRateCard);
router.post('/:id/archive', authorize('MANAGE_RATE_CARDS'), rateCardController.archiveRateCard);
router.delete('/:id', authorize('DELETE_RATE_CARDS'), rateCardController.deleteRateCard);

router.put('/:id/assignments', authorize('MANAGE_RATE_CARDS'), rateCardController.setAssignments);
router.get('/:id/revisions', authorize('MANAGE_RATE_CARDS'), rateCardController.listRevisions);
router.post('/:id/revisions/:revisionId/restore', authorize('MANAGE_RATE_CARDS'), rateCardController.restoreRevision);

module.exports = router;

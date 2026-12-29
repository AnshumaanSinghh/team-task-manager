const express = require('express');
const {
  createProject, getProjects, getProjectById, updateProject, deleteProject,
  generateShareLink, revokeShareLink, getPublicProject, getProjectActivity,
  getProjectPulse, getPlaybackHighlights, getStandup
} = require('../controllers/projectController');
const { protect } = require('../middleware/authMiddleware');

// Every handler checks access to its project itself (see lib/access.js): changing a
// project or its tasks needs an admin or the member who created that project.
const router = express.Router();

router.get('/public/:shareId', getPublicProject);

router.route('/').get(protect, getProjects).post(protect, createProject);
router.route('/:id')
  .get(protect, getProjectById)
  .put(protect, updateProject)
  .delete(protect, deleteProject);
router.get('/:id/activity', protect, getProjectActivity);
router.get('/:id/pulse', protect, getProjectPulse);
router.get('/:id/playback-highlights', protect, getPlaybackHighlights);
router.get('/:id/standup', protect, getStandup);
router.route('/:id/share').post(protect, generateShareLink).delete(protect, revokeShareLink);

module.exports = router;

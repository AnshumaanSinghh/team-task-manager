const express = require('express');
const {
  getTasks, createTask, updateTask, deleteTask, getDashboardStats,
  getComments, addComment, deleteComment, toggleDecision,
  aiCreateTask, aiPlan, bulkCreateTasks, suggestNextStep, toggleKudos,
  startFocus, stopFocus
} = require('../controllers/taskController');
const { protect } = require('../middleware/authMiddleware');
const { rateLimit } = require('../lib/rateLimit');

// Every handler checks access to its project itself (see lib/access.js): changing a
// project or its tasks needs an admin or the member who created that project.
const router = express.Router();
const aiLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 40, message: 'AI request limit reached. Try again in a few minutes.' });

router.get('/dashboard', protect, getDashboardStats);
router.post('/ai-create', protect, aiLimiter, aiCreateTask);
router.post('/ai-plan', protect, aiLimiter, aiPlan);
router.post('/bulk', protect, bulkCreateTasks);
router.post('/focus/stop', protect, stopFocus);

router.route('/').get(protect, getTasks).post(protect, createTask);
router.route('/:id').put(protect, updateTask).delete(protect, deleteTask);

router.route('/:id/comments').get(protect, getComments).post(protect, addComment);
router.delete('/:id/comments/:commentId', protect, deleteComment);
router.put('/:id/comments/:commentId/decision', protect, toggleDecision);
router.get('/:id/suggest-next-step', protect, suggestNextStep);
router.post('/:id/kudos', protect, toggleKudos);
router.post('/:id/focus', protect, startFocus);

module.exports = router;

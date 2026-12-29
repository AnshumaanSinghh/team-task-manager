const mongoose = require('mongoose');
const Project = require('../models/Project');
const Task = require('../models/Task');
const { httpError } = require('./http');

const isAdmin = (user) => user?.role === 'Admin';

const isValidId = (id) => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)
  || id instanceof mongoose.Types.ObjectId;

const isValidIdList = (ids) => Array.isArray(ids) && ids.every((id) => isValidId(String(id)));

const assertId = (id, label = 'id') => {
  if (!isValidId(id)) throw httpError(400, `Invalid ${label}`);
};

const sameId = (a, b) => a != null && b != null && String(a._id || a) === String(b._id || b);

// The only sign-up path to the Admin role besides the first account of an empty
// deployment. Closed unless it is switched on explicitly.
const adminSignupOpen = () => (process.env.ALLOW_ADMIN_SIGNUP || '').trim().toLowerCase() === 'true';

// Admins manage every project, members only the projects they created.
const canManageProject = (project, user) => isAdmin(user) || sameId(project.createdBy, user);

const isProjectMember = (project, user) => project.members.some((m) => sameId(m, user));

// Projects a user can see: admins see every project, members only their own.
async function visibleProjectIds(user) {
  const filter = isAdmin(user) ? {} : { members: user._id };
  const projects = await Project.find(filter).select('_id').lean();
  return projects.map((p) => p._id);
}

// People a user may see and add to projects. Admins pick from everyone; members only
// from people they share a project with, so a new account cannot collect every email
// address by listing users or by adding strangers to a project of its own.
async function directoryFilter(user) {
  if (isAdmin(user)) return {};
  const ids = await Project.distinct('members', { members: user._id });
  return { _id: { $in: [...ids, user._id] } };
}

// With `manage`, being a member is not enough: see canManageProject.
async function getProjectForUser(projectId, user, { populate = false, manage = false } = {}) {
  assertId(String(projectId), 'project id');
  let query = Project.findById(projectId);
  if (populate) {
    query = query.populate('members', 'name email role').populate('createdBy', 'name');
  }
  const project = await query;
  if (!project) throw httpError(404, 'Project not found');
  if (!isAdmin(user) && !isProjectMember(project, user)) {
    throw httpError(403, 'You are not a member of this project');
  }
  if (manage && !canManageProject(project, user)) {
    throw httpError(403, 'Only the project creator or an admin can do that');
  }
  return project;
}

async function getTaskForUser(taskId, user, options) {
  assertId(String(taskId), 'task id');
  const task = await Task.findById(taskId);
  if (!task) throw httpError(404, 'Task not found');
  const project = await getProjectForUser(task.projectId, user, options);
  return { task, project };
}

module.exports = {
  isAdmin, adminSignupOpen, canManageProject, isValidId, isValidIdList, assertId, sameId, isProjectMember,
  visibleProjectIds, directoryFilter, getProjectForUser, getTaskForUser
};

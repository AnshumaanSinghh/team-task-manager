const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Project = require('../models/Project');
const { httpError } = require('../lib/http');
const { isAdmin } = require('../lib/access');

const generateToken = (id) => jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: '7d' });

const serializeFocus = (focus) => {
  if (!focus?.task || !focus.endsAt) return null;
  return {
    task: focus.task._id ? { _id: focus.task._id, title: focus.task.title } : { _id: focus.task },
    project: focus.project,
    startedAt: focus.startedAt,
    endsAt: focus.endsAt
  };
};

const serializeUser = (user, token) => ({
  _id: user.id,
  name: user.name,
  email: user.email,
  role: user.role,
  focus: serializeFocus(user.focus),
  ...(token ? { token } : {})
});

const registerUser = async (req, res) => {
  const { name, email, password, role } = req.body || {};

  if (!name || !email || !password) throw httpError(400, 'Please add all required fields');
  if (typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
    throw httpError(400, 'Invalid input');
  }

  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();

  if (!/^\S+@\S+\.\S+$/.test(cleanEmail)) throw httpError(400, 'Please provide a valid email address');
  if (password.length < 6) throw httpError(400, 'Password must be at least 6 characters');
  if (password.length > 128) throw httpError(400, 'Password cannot exceed 128 characters');
  if (!cleanName || cleanName.length > 100) throw httpError(400, 'Name must be 1-100 characters');

  const exists = await User.findOne({ email: cleanEmail });
  if (exists) throw httpError(400, 'User already exists with this email');

  // Admins see every project. ALLOW_ADMIN_SIGNUP=false closes the public route to
  // that role, except for the very first admin of a new deployment.
  if (role === 'Admin' && process.env.ALLOW_ADMIN_SIGNUP === 'false' && await User.exists({ role: 'Admin' })) {
    throw httpError(403, 'Admin sign-up is closed. Create a Member account or ask an existing admin.');
  }

  const user = await User.create({
    name: cleanName,
    email: cleanEmail,
    password,
    role: role === 'Admin' ? 'Admin' : 'Member'
  });

  res.status(201).json(serializeUser(user, generateToken(user._id)));
};

const loginUser = async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
    throw httpError(400, 'Email and password are required');
  }

  const user = await User.findOne({ email: email.trim().toLowerCase() });
  if (!user || !(await user.matchPassword(password))) throw httpError(401, 'Invalid email or password');

  res.json(serializeUser(user, generateToken(user._id)));
};

const getMe = async (req, res) => {
  const user = await User.findById(req.user._id).populate('focus.task', 'title');
  if (user.focus?.endsAt && user.focus.task && !user.focus.task._id) user.focus.task = null;
  res.json(serializeUser(user));
};

const getUsers = async (req, res) => {
  // Admins pick project members from everyone. Members only see people they share a
  // project with, so a new account cannot collect every email address.
  let filter = {};
  if (!isAdmin(req.user)) {
    const ids = await Project.distinct('members', { members: req.user._id });
    filter = { _id: { $in: [...ids, req.user._id] } };
  }
  const users = await User.find(filter).select('name email role createdAt').sort({ name: 1 });
  res.json(users);
};

module.exports = { registerUser, loginUser, getMe, getUsers, serializeFocus };

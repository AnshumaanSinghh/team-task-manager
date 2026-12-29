const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { httpError } = require('../lib/http');
const { adminSignupOpen, directoryFilter } = require('../lib/access');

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

const adminSignupClosed = () => httpError(403, 'Admin sign-up is closed. Create a Member account: you can still create and manage your own projects.');

// The very first account of an empty deployment may be an admin. Checking and then
// inserting is not atomic, so the unique `firstAdmin` index decides between
// simultaneous claims, and a claim is undone if another admin appeared meanwhile.
async function createFirstAdmin(fields) {
  if (await User.exists({})) throw adminSignupClosed();
  await User.createIndexes(); // an empty database may not have its indexes yet

  let user;
  try {
    user = await User.create({ ...fields, role: 'Admin', firstAdmin: true });
  } catch (error) {
    if (error.code === 11000) throw adminSignupClosed();
    throw error;
  }
  if (await User.exists({ role: 'Admin', _id: { $ne: user._id } })) {
    await user.deleteOne();
    throw adminSignupClosed();
  }
  return user;
}

// Lets the sign-up page offer the Admin role only when the server would accept it.
const getSignupOptions = async (req, res) => {
  const firstAdmin = !(await User.exists({}));
  res.json({ adminSignup: firstAdmin || adminSignupOpen(), firstAdmin });
};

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

  // Admins see and can delete every project, so the public route to that role is
  // closed unless ALLOW_ADMIN_SIGNUP=true.
  const fields = { name: cleanName, email: cleanEmail, password };
  const user = role === 'Admin' && !adminSignupOpen()
    ? await createFirstAdmin(fields)
    : await User.create({ ...fields, role: role === 'Admin' ? 'Admin' : 'Member' });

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
  const users = await User.find(await directoryFilter(req.user)).select('name email role createdAt').sort({ name: 1 });
  res.json(users);
};

module.exports = { registerUser, getSignupOptions, loginUser, getMe, getUsers, serializeFocus };

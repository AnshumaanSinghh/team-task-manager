const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { isValidId } = require('../lib/access');

const protect = async (req, res, next) => {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Not authorized, no token' });
  }

  let id;
  try {
    ({ id } = jwt.verify(header.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] }));
  } catch {
    id = null;
  }
  if (!isValidId(id)) return res.status(401).json({ message: 'Session expired. Please sign in again.' });

  // Outside the try: a database hiccup is a server error, not an expired session,
  // and must not sign people out.
  req.user = await User.findById(id).select('-password');

  if (!req.user) return res.status(401).json({ message: 'User no longer exists' });
  return next();
};

const admin = (req, res, next) => {
  if (req.user && req.user.role === 'Admin') return next();
  return res.status(403).json({ message: 'Only admins can do that' });
};

module.exports = { protect, admin };

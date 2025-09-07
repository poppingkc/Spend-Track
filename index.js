const LoginLog = require('./loginlog.model');
const User = require('./user.model');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
// Helper: send email (for password reset, use ethereal for dev)
const transporter = nodemailer.createTransport({
  host: 'smtp.ethereal.email',
  port: 587,
  auth: {
    user: process.env.ETHEREAL_USER,
    pass: process.env.ETHEREAL_PASS
  }
});

// Register user (limit 50)
app.post('/api/auth/register', async (req, res) => {
  const userCount = await User.countDocuments();
  if (userCount >= 50) {
    return res.status(400).json({ error: 'User limit reached. Registration closed.' });
  }
  const { username, email, password } = req.body;
  if (!username || !email || !password) return res.status(400).json({ error: 'All fields required.' });
  try {
    const user = new User({ username, email, password });
    await user.save();
    // If 50th user, send message to all users (simulate broadcast)
    if (userCount + 1 === 50) {
      // In real app, use websockets or notification system
      // Here, just log to server
      console.log('FULL CAPACITY: 50 users registered!');
    }
    res.status(201).json({ message: 'Registered successfully.' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Login
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  const user = await User.findOne({ username });
  if (!user) return res.status(400).json({ error: 'Invalid credentials.' });
  const match = await user.comparePassword(password);
  if (!match) return res.status(400).json({ error: 'Invalid credentials.' });
  // Log login event
  await LoginLog.create({ userId: user._id, username: user.username, event: 'login' });
  // For demo: return user id (in real app, use JWT)
  res.json({ message: 'Login successful.', userId: user._id });
});

// Log logout event (frontend should call this on logout)
app.post('/api/auth/logout', async (req, res) => {
  const { userId, username } = req.body;
  if (userId && username) {
    await LoginLog.create({ userId, username, event: 'logout' });
  }
  res.json({ message: 'Logout logged.' });
});

// Get weekly login stats (returns array of {date, count})
app.get('/api/logins/weekly', async (req, res) => {
  const now = new Date();
  const weekAgo = new Date(now);
  weekAgo.setDate(now.getDate() - 6);
  // Group by day
  const logs = await LoginLog.aggregate([
    { $match: { event: 'login', timestamp: { $gte: weekAgo } } },
    { $group: {
      _id: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } },
      count: { $sum: 1 }
    }},
    { $sort: { _id: 1 } }
  ]);
  // Fill missing days
  const result = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekAgo);
    d.setDate(weekAgo.getDate() + i);
    const dateStr = d.toISOString().slice(0, 10);
    const found = logs.find(l => l._id === dateStr);
    result.push({ date: dateStr, count: found ? found.count : 0 });
  }
  res.json(result);
});

// Request password reset
app.post('/api/auth/request-reset', async (req, res) => {
  const { email } = req.body;
  const user = await User.findOne({ email });
  if (!user) return res.status(400).json({ error: 'No user with that email.' });
  const token = crypto.randomBytes(20).toString('hex');
  user.resetToken = token;
  user.resetTokenExpiry = Date.now() + 1000 * 60 * 30; // 30 min
  await user.save();
  // Send email (ethereal)
  const info = await transporter.sendMail({
    from: 'noreply@spenttrack.com',
    to: user.email,
    subject: 'Spent Track Password Reset',
    text: `Reset your password: http://localhost:3000/reset/${token}`
  });
  res.json({ message: 'Reset email sent (check ethereal inbox for demo).' });
});

// Reset password
app.post('/api/auth/reset', async (req, res) => {
  const { token, password } = req.body;
  const user = await User.findOne({ resetToken: token, resetTokenExpiry: { $gt: Date.now() } });
  if (!user) return res.status(400).json({ error: 'Invalid or expired token.' });
  user.password = password;
  user.resetToken = undefined;
  user.resetTokenExpiry = undefined;
  await user.save();
  res.json({ message: 'Password reset successful.' });
});


require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const Limit = require('./limit.model');

const app = express();
app.use(cors());
app.use(express.json());

// MongoDB connection
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/spendingtracker', {
  useNewUrlParser: true,
  useUnifiedTopology: true
});

const spendingSchema = new mongoose.Schema({
  amount: Number,
  category: {
    type: String,
    enum: ['non-credit-card', 'credit-card'],
    required: true
  },
  date: { type: Date, default: Date.now }
});

const Spending = mongoose.model('Spending', spendingSchema);


// Add a new spending
app.post('/api/spendings', async (req, res) => {
  try {
    const { amount, category } = req.body;
    const spending = new Spending({ amount, category });
    await spending.save();

    // Get current limit and total after adding
    const limitDoc = await Limit.findOne().sort({ createdAt: -1 });
    const spendings = await Spending.find();
    const total = spendings.reduce((sum, s) => sum + s.amount, 0);
    let alarm = null;
    let remaining = null;
    if (limitDoc) {
      remaining = limitDoc.amount - total;
      if (total >= 0.9 * limitDoc.amount) {
        alarm = `Warning: You are near your spending limit of $${limitDoc.amount}!`;
      }
    }
    res.status(201).json({ spending, total, remaining, alarm });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});


// Get spendings for the past month
app.get('/api/spendings/month', async (req, res) => {
  const oneMonthAgo = new Date();
  oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1);
  const spendings = await Spending.find({ date: { $gte: oneMonthAgo } });
  res.json(spendings);
});


// Get total spendings (all time) and alarm/remaining
app.get('/api/spendings/total', async (req, res) => {
  const spendings = await Spending.find();
  const total = spendings.reduce((sum, s) => sum + s.amount, 0);
  const nonCredit = spendings.filter(s => s.category === 'non-credit-card').reduce((sum, s) => sum + s.amount, 0);
  const credit = spendings.filter(s => s.category === 'credit-card').reduce((sum, s) => sum + s.amount, 0);
  const limitDoc = await Limit.findOne().sort({ createdAt: -1 });
  let alarm = null;
  let remaining = null;
  if (limitDoc) {
    remaining = limitDoc.amount - total;
    if (total >= 0.9 * limitDoc.amount) {
      alarm = `Warning: You are near your spending limit of $${limitDoc.amount}!`;
    }
  }
  res.json({ total, nonCredit, credit, remaining, alarm });
});

// Set a new spending limit
app.post('/api/limit', async (req, res) => {
  try {
    const { amount } = req.body;
    if (typeof amount !== 'number' || amount <= 0) {
      return res.status(400).json({ error: 'Limit must be a positive number.' });
    }
    const limit = new Limit({ amount });
    await limit.save();
    res.status(201).json(limit);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Get the current spending limit
app.get('/api/limit', async (req, res) => {
  const limitDoc = await Limit.findOne().sort({ createdAt: -1 });
  if (!limitDoc) return res.json({ amount: null });
  res.json({ amount: limitDoc.amount });
});

// Get all spendings (for monthly chart)
app.get('/api/spendings/all', async (req, res) => {
  const spendings = await Spending.find();
  res.json(spendings);
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`Backend running on port ${PORT}`));

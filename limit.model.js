const mongoose = require('mongoose');

const limitSchema = new mongoose.Schema({
  amount: { type: Number, required: true },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Limit', limitSchema);

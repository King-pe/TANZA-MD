const mongoose = require('mongoose');

const SettingSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  react: { type: Boolean, default: false },
  statusview: { type: Boolean, default: true },
  statuscomment: { type: Boolean, default: false },
  statusreply: { type: String, default: 'Tanza-MD: Status nzuri!' },
  prefix: { type: String, default: '.' },
  mode: { type: String, enum: ['private', 'public'], default: 'private' },
  ownerNumber: { type: String, default: '' },
  deployedUrl: { type: String, default: '' },
  pingIntervalMs: { type: Number, default: 180000 },
  publicPairingEnabled: { type: Boolean, default: true },
  autoAiPrivate: { type: Boolean, default: true },
  autoAiGroup: { type: Boolean, default: false },
  antiKickEnabled: { type: Boolean, default: true },
  autoRejoinEnabled: { type: Boolean, default: true },
  antiRogueAdminEnabled: { type: Boolean, default: true },
  ruleModerationEnabled: { type: Boolean, default: true },
  blockLinks: { type: Boolean, default: true },
  warningLimit: { type: Number, default: 2 },
  bannedWords: { type: [String], default: [] },
  pairedAiUsers: { type: [String], default: [] },
});

const SessionSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  session: { type: String, required: true },
});

const UserSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  joinedAt: { type: Date, default: Date.now },
  premiumUntil: { type: Date },
  isTrialUsed: { type: Boolean, default: false },
  warnings: { type: Number, default: 0 },
  banned: { type: Boolean, default: false },
  banReason: { type: String, default: '' },
  bannedAt: { type: Date, default: null },
  lastOrder: {
    order_id: String,
    status: String,
    amount: Number,
    createdAt: Date,
  },
});

const Setting = mongoose.models.Setting || mongoose.model('Setting', SettingSchema);
const Session = mongoose.models.Session || mongoose.model('Session', SessionSchema);
const User = mongoose.models.User || mongoose.model('User', UserSchema);

module.exports = { Setting, Session, User };

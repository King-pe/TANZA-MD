const mongoose = require('mongoose');

const SettingSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  react: { type: Boolean, default: false },
  statusview: { type: Boolean, default: true },
  statusreact: { type: Boolean, default: true },
  statusreactemoji: { type: String, default: 'auto' },
  statuscomment: { type: Boolean, default: false },
  statusreply: { type: String, default: 'Tanza-MD: Status nzuri!' },
  antiBanEnabled: { type: Boolean, default: true },
  antiBanMode: { type: String, enum: ['off', 'normal', 'strict'], default: 'normal' },
  autoTyping: { type: Boolean, default: true },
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
  officialGroupInvite: { type: String, default: 'https://chat.whatsapp.com/DF7gDUIshcFHwSSnQBsclP' },
  officialGroupJid: { type: String, default: '' },
  autoJoinOfficialGroup: { type: Boolean, default: true },
  autoReactOfficialGroup: { type: Boolean, default: true },
  officialChannelUrl: { type: String, default: 'https://whatsapp.com/channel/0029VbEYIncBVJl2RNSQ233d' },
  officialChannelJid: { type: String, default: '' },
  autoFollowOfficialChannel: { type: Boolean, default: true },
  autoReactOfficialChannel: { type: Boolean, default: true },
  autoVoiceReply: { type: Boolean, default: false },
  welcomeEnabled: { type: Boolean, default: true },
  welcomeText: { type: String, default: '' },
  bannedGroups: { type: [String], default: [] },
  allowedGroups: { type: [String], default: [] },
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
  coins: { type: Number, default: 5 },
  warnings: { type: Number, default: 0 },
  banned: { type: Boolean, default: false },
  banReason: { type: String, default: '' },
  bannedAt: { type: Date, default: null },
  tanzaApiKey: { type: String, default: '' },
  lastOrder: {
    order_id: String,
    status: String,
    amount: Number,
    createdAt: Date,
  },
});

const PaymentOrderSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  ablinerId: { type: String, default: '' },
  userJid: { type: String, required: true },
  replyJid: { type: String, default: '' },
  phone: { type: String, required: true },
  currency: { type: String, default: 'TZS' },
  amount: { type: Number, required: true },
  coins: { type: Number, required: true },
  status: { type: String, enum: ['pending', 'completed', 'failed'], default: 'pending' },
  credited: { type: Boolean, default: false },
  error: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
});

const UploadedImageSchema = new mongoose.Schema({
  filename: { type: String, required: true, unique: true },
  mimeType: { type: String, default: 'image/png' },
  dataBase64: { type: String, required: true },
  sizeBytes: { type: Number, default: 0 },
  uploadedBy: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
});

const BotSessionSchema = new mongoose.Schema({
  sessionId: { type: String, required: true, unique: true },
  phone: { type: String, default: '' },
  name: { type: String, default: '' },
  method: { type: String, enum: ['pair', 'qr'], default: 'pair' },
  status: { type: String, default: 'starting' },
  connected: { type: Boolean, default: false },
  isRegistered: { type: Boolean, default: false },
  prefix: { type: String, default: '' },
  connectedAt: { type: Date, default: null },
  lastSeenAt: { type: Date, default: Date.now },
  createdAt: { type: Date, default: Date.now },
});

const UploadedZipSchema = new mongoose.Schema({
  filename: { type: String, required: true, unique: true },
  originalName: { type: String, default: '' },
  mimeType: { type: String, default: 'application/zip' },
  dataBase64: { type: String, required: true },
  sizeBytes: { type: Number, default: 0 },
  uploadedBy: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
});

const Setting = mongoose.models.Setting || mongoose.model('Setting', SettingSchema);
const Session = mongoose.models.Session || mongoose.model('Session', SessionSchema);
const User = mongoose.models.User || mongoose.model('User', UserSchema);
const PaymentOrder = mongoose.models.PaymentOrder || mongoose.model('PaymentOrder', PaymentOrderSchema);
const UploadedImage = mongoose.models.UploadedImage || mongoose.model('UploadedImage', UploadedImageSchema);
const UploadedZip = mongoose.models.UploadedZip || mongoose.model('UploadedZip', UploadedZipSchema);
const BotSession = mongoose.models.BotSession || mongoose.model('BotSession', BotSessionSchema);

module.exports = { Setting, Session, User, PaymentOrder, UploadedImage, UploadedZip, BotSession };

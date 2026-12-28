import mongoose from 'mongoose'
import { PLAN_CONFIG, PLAN_NAMES } from '../config/plans.js'

const processedWebhookEventSchema = new mongoose.Schema(
  {
    eventId: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ['processing', 'processed'],
      required: true,
    },
    processedAt: {
      type: Date,
    },
  },
  {
    _id: false,
  },
)

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 80,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
      unique: true,
    },
    password: {
      type: String,
      required: true,
      minlength: 8,
      select: false,
    },
    role: {
      type: String,
      enum: ['admin', 'user'],
      default: 'user',
    },
    refreshToken: {
      type: String,
      select: false,
    },
    plan: {
      type: String,
      enum: PLAN_NAMES,
      default: PLAN_CONFIG.free.id,
    },
    storageLimit: {
      type: Number,
      default: PLAN_CONFIG.free.storageLimitBytes,
    },
    storageUsed: {
      type: Number,
      default: 0,
    },
    stripeCustomerId: {
      type: String,
    },
    stripeSubscriptionId: {
      type: String,
    },
    subscriptionStatus: {
      type: String,
      default: 'inactive',
    },
    subscriptionEndDate: {
      type: Date,
    },
    cancelAtPeriodEnd: {
      type: Boolean,
      default: false,
    },
    trialEndDate: {
      type: Date,
    },
    lastSubscriptionEventCreatedAt: {
      type: Date,
      select: false,
    },
    processedWebhookEvents: {
      type: [processedWebhookEventSchema],
      default: [],
      select: false,
    },
  },
  {
    timestamps: true,
  },
)

userSchema.set('toJSON', {
  transform(_document, returnedObject) {
    delete returnedObject.password
    delete returnedObject.refreshToken
    delete returnedObject.lastSubscriptionEventCreatedAt
    delete returnedObject.processedWebhookEvents
    delete returnedObject.__v
    return returnedObject
  },
})

const User = mongoose.model('User', userSchema)

export default User

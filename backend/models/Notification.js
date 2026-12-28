import mongoose from 'mongoose'

const notificationSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    type: {
      type: String,
      enum: [
        'subscription_expiry_reminder',
        'subscription_expired',
        'payment_succeeded',
      ],
      required: true,
    },
    message: {
      type: String,
      required: true,
    },
    subscriptionId: {
      type: String,
      required: true,
    },
    invoiceId: {
      type: String,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: {
      createdAt: true,
      updatedAt: false,
    },
  },
)

notificationSchema.index(
  { subscriptionId: 1, type: 1 },
  {
    unique: true,
    partialFilterExpression: {
      type: {
        $in: [
          'subscription_expiry_reminder',
          'subscription_expired',
        ],
      },
    },
  },
)

notificationSchema.index(
  { invoiceId: 1, type: 1 },
  {
    unique: true,
    partialFilterExpression: {
      type: 'payment_succeeded',
      invoiceId: { $type: 'string' },
    },
  },
)

const Notification = mongoose.model(
  'Notification',
  notificationSchema,
)

export default Notification

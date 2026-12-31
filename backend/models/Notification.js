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
        'payment_failed',
        'payment_recovered',
        'team_invitation',
      ],
      required: true,
    },
    message: {
      type: String,
      required: true,
    },
    subscriptionId: {
      type: String,
      required() {
        return this.type !== 'team_invitation'
      },
    },
    invitationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'TeamInvitation',
      required() {
        return this.type === 'team_invitation'
      },
    },
    inviterName: {
      type: String,
      required() {
        return this.type === 'team_invitation'
      },
    },
    projectName: {
      type: String,
      required() {
        return this.type === 'team_invitation'
      },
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

notificationSchema.index(
  { invoiceId: 1, type: 1 },
  {
    unique: true,
    partialFilterExpression: {
      type: 'payment_failed',
      invoiceId: { $type: 'string' },
    },
    name: 'payment_failed_invoice_type_unique',
  },
)

notificationSchema.index(
  { invoiceId: 1, type: 1 },
  {
    unique: true,
    partialFilterExpression: {
      type: 'payment_recovered',
      invoiceId: { $type: 'string' },
    },
    name: 'payment_recovered_invoice_type_unique',
  },
)

const Notification = mongoose.model(
  'Notification',
  notificationSchema,
)

export default Notification

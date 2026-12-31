import express from 'express'
import cors from 'cors'
import healthRoutes from './routes/healthRoutes.js'
import authRoutes from './routes/authRoutes.js'
import projectRoutes from './routes/projectRoutes.js'
import notificationRoutes from './routes/notificationRoutes.js'
import invitationRoutes from './routes/invitationRoutes.js'
import subscriptionRoutes from './routes/subscriptionRoutes.js'
import subscriptionWebhookRoutes from './routes/subscriptionWebhookRoutes.js'
import {
  errorHandler,
  notFound,
} from './middleware/errorMiddleware.js'

const app = express()

const allowedOrigins = [
  'http://localhost:5173',
  'https://subscription-platform-taupe.vercel.app',
]

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  }),
)

app.use(
  '/api/subscriptions/webhook',
  express.raw({ type: 'application/json' }),
  subscriptionWebhookRoutes,
)
app.use(express.json())

app.use('/api/health', healthRoutes)
app.use('/api/auth', authRoutes)
app.use('/api/projects', projectRoutes)
app.use('/api/invitations', invitationRoutes)
app.use('/api/notifications', notificationRoutes)
app.use('/api/subscriptions', subscriptionRoutes)

app.use(notFound)
app.use(errorHandler)

export default app

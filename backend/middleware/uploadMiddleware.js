import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import multer from 'multer'

const backendDirectory = path.dirname(
  path.dirname(fileURLToPath(import.meta.url)),
)
export const uploadsDirectory = path.join(backendDirectory, 'uploads')

mkdirSync(uploadsDirectory, { recursive: true })

const storage = multer.diskStorage({
  destination: uploadsDirectory,
  filename(_req, file, callback) {
    const extension = path.extname(file.originalname)
    callback(null, `${randomUUID()}${extension}`)
  },
})

export const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024,
  },
})

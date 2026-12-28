import 'express-session'
import 'passport'

declare global {
  namespace Express {
    interface User {
      id: string
      displayName: string
      username: string | null
      email: string | null
      avatarUrl: string | null
    }
  }
}

export {}

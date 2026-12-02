import type { Bindings } from './auth.server'
import type { AuthConfig } from './modules/operator-auth/index.mjs'

export function publicDevExchange(request: Request, env: Bindings, branding: AuthConfig['branding']): Promise<Response | null>

import { defineStore } from 'pinia'

interface SessionState {
  username: string | null
  displayName: string | null
  email: string | null
  loggedIn: boolean
  loading: boolean
  error: string | null
  /** True once the first fetchSession() has completed, regardless of outcome */
  initialized: boolean
}

/**
 * Resets all user-scoped Pinia stores so switching accounts in the SPA
 * can never flash or reuse another user's emails, folders, threads, or drafts.
 */
export function resetUserDataStores() {
  useMailStore().$reset()
  useMailboxesStore().$reset()
  useThreadStore().$reset()
  useComposerStore().$reset()
}

export const useSessionStore = defineStore('session', {
  state: (): SessionState => ({
    username: null,
    displayName: null,
    email: null,
    loggedIn: false,
    loading: false,
    error: null,
    initialized: false,
  }),

  actions: {
    /**
     * Signs in with the mailbox email and password.
     * Credentials go to our server, which exchanges them with Stalwart.
     * The password is not kept in the session.
     */
    async login(email: string, password: string, otp?: string) {
      this.loading = true
      this.error = null
      try {
        await $fetch('/api/auth/login', {
          method: 'POST',
          body: { email, password, otp: otp || undefined },
        })
        // Clear any leftover client state from a previous user before loading the new session
        resetUserDataStores()
        await this.fetchSession()
        if (!this.loggedIn) {
          this.error = 'Signed in, but the session could not be loaded. Check cookie/HTTPS settings.'
          return 'error' as const
        }
        await navigateTo('/mail/inbox')
        return 'ok' as const
      }
      catch (err: unknown) {
        const body = (err as { data?: { code?: string; statusMessage?: string; message?: string; data?: { code?: string } } })?.data
        const code = body?.data?.code ?? body?.code
        const message = body?.statusMessage
          ?? body?.message
          ?? (err as { statusMessage?: string })?.statusMessage
          ?? 'Sign-in failed'
        if (code === 'mfa_required') {
          this.error = message
          return 'mfa' as const
        }
        this.error = message
        this.loggedIn = false
        return 'error' as const
      }
      finally {
        this.loading = false
      }
    },

    async logout() {
      const currentUser = this.username ?? this.email ?? undefined
      // Drop Stalwart push subscription before clearing the server session
      await teardownWebPush(currentUser).catch(() => {})
      await $fetch('/api/auth/logout', { method: 'POST' }).catch(() => {})
      resetUserDataStores()
      this.$reset()
      this.initialized = true
      await navigateTo('/login')
    },

    /** Rehydrates from the server-side session via the opaque signed cookie. */
    async fetchSession() {
      this.loading = true
      try {
        const res = await $fetch<{ username: string; displayName: string; email: string }>(
          '/api/session',
        )
        const userChanged = this.username && this.username !== res.username
        if (userChanged) {
          resetUserDataStores()
        }
        this.username    = res.username
        this.displayName = res.displayName
        this.email       = res.email
        this.loggedIn    = true
      }
      catch {
        resetUserDataStores()
        this.username    = null
        this.displayName = null
        this.email       = null
        this.loggedIn    = false
      }
      finally {
        this.loading     = false
        this.initialized = true
      }
    },
  },
})

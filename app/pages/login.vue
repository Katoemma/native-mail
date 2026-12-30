<script setup lang="ts">
import { ArrowRight, Eye, EyeOff, Loader2 } from '@lucide/vue'
import logoUrl from '~/assets/images/logo.png'
import { Input } from '@/components/ui/input'

definePageMeta({ layout: false })

useHead({
  title: "Login . Native Mail",
  link: [
    {
      rel: 'stylesheet',
      href: 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap',
    },
  ],
})

const sessionStore = useSessionStore()
const route = useRoute()

const oauthError = computed(() => route.query.error as string | undefined)
const sessionExpired = computed(() => route.query.reason === 'session_expired')
const ready = ref(false)

const email = ref('')
const password = ref('')
const showPassword = ref(false)
const otp = ref('')
const needsOtp = ref(false)

async function onSubmit() {
  const result = await sessionStore.login(
    email.value.trim(),
    password.value,
    needsOtp.value ? otp.value.trim() : undefined,
  )
  if (result === 'mfa') needsOtp.value = true
}

onMounted(async () => {
  requestAnimationFrame(() => { ready.value = true })
  if (!sessionStore.initialized) {
    await sessionStore.fetchSession()
  }
  if (sessionStore.loggedIn) await navigateTo('/mail/inbox')
})
</script>

<template>
  <div class="login-page relative min-h-svh overflow-hidden">
    <!-- Atmosphere -->
    <div class="pointer-events-none absolute inset-0" aria-hidden="true">
      <div class="login-wash absolute inset-0" />
      <div class="login-grid absolute inset-0 opacity-[0.35]" />
      <div class="login-orb login-orb-a absolute -top-24 -right-16 size-[28rem] rounded-full" />
      <div class="login-orb login-orb-b absolute -bottom-32 -left-20 size-[24rem] rounded-full" />
      <svg
        class="login-envelope absolute right-[8%] top-1/2 hidden w-[min(42vw,28rem)] -translate-y-1/2 text-primary/10 lg:block"
        viewBox="0 0 320 240" fill="none">
        <rect x="24" y="48" width="272" height="160" rx="18" stroke="currentColor" stroke-width="2" />
        <path d="M24 68 L160 148 L296 68" stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
        <circle cx="248" cy="168" r="6" fill="currentColor" opacity="0.35" />
        <circle cx="268" cy="168" r="6" fill="currentColor" opacity="0.22" />
        <circle cx="288" cy="168" r="6" fill="currentColor" opacity="0.12" />
      </svg>
    </div>

    <div class="relative z-10 flex min-h-svh flex-col items-center justify-center px-6 py-12">
      <div :class="[
        'w-full max-w-md transition-all duration-500 ease-[cubic-bezier(0.23,1,0.32,1)]',
        ready ? 'translate-y-0 opacity-100' : 'translate-y-3 opacity-0',
      ]">
        <!-- Brand lockup -->
        <div class="mb-10 flex flex-col items-center text-center">
          <div
            :class="[
              'w-full max-w-[200px] sm:max-w-[220px]',
              'transition-all duration-500 ease-[cubic-bezier(0.23,1,0.32,1)]',
              ready ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0',
            ]"
          >
            <img
              :src="logoUrl"
              alt="Native"
              class="mx-auto h-8 w-auto max-w-full object-contain sm:h-9"
              width="640"
              height="200"
            >
          </div>
          <h1 class="sr-only">Native Mail</h1>
          <p class="mt-5 max-w-xs text-[0.95rem] leading-relaxed text-muted-foreground">
            Building the next biggest business ecosystem.
          </p>
        </div>

        <!-- Errors -->
        <div v-if="sessionExpired"
          class="mb-5 rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm text-foreground"
          role="status">
          <p class="font-semibold">Session expired</p>
          <p class="mt-0.5 text-muted-foreground">Please sign in again to continue.</p>
        </div>
        <div v-if="oauthError"
          class="mb-5 rounded-xl border border-destructive/25 bg-destructive/8 px-4 py-3 text-sm text-destructive"
          role="alert">
          <p class="font-semibold">Authentication failed</p>
          <p class="mt-0.5 opacity-80">{{ oauthError }}</p>
        </div>

        <form
          class="login-panel rounded-2xl border border-border/80 bg-background/80 p-6 backdrop-blur-md sm:p-7"
          @submit.prevent="onSubmit"
        >
          <div class="mb-6 space-y-1.5">
            <h2 class="login-brand text-lg font-semibold tracking-tight text-foreground">
              Sign in
            </h2>
            <p class="text-sm leading-relaxed text-muted-foreground">
              Use your mailbox email and password.
            </p>
          </div>

          <div class="space-y-3">
            <div class="space-y-1.5">
              <label for="email" class="text-sm font-medium text-foreground">Email</label>
              <Input
                id="email"
                v-model="email"
                type="email"
                autocomplete="username"
                required
                placeholder="you@example.com"
                class="h-11 bg-background"
              />
            </div>
            <div class="space-y-1.5">
              <label for="password" class="text-sm font-medium text-foreground">Password</label>
              <div class="relative">
                <Input
                  id="password"
                  v-model="password"
                  :type="showPassword ? 'text' : 'password'"
                  autocomplete="current-password"
                  required
                  placeholder="Password"
                  class="h-11 bg-background pr-11"
                />
                <button
                  type="button"
                  class="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-muted-foreground hover:text-foreground"
                  :aria-label="showPassword ? 'Hide password' : 'Show password'"
                  :aria-pressed="showPassword"
                  @click="showPassword = !showPassword"
                >
                  <EyeOff v-if="showPassword" class="size-4" :stroke-width="1.75" />
                  <Eye v-else class="size-4" :stroke-width="1.75" />
                </button>
              </div>
            </div>
            <div v-if="needsOtp" class="space-y-1.5">
              <label for="otp" class="text-sm font-medium text-foreground">Authenticator code</label>
              <Input
                id="otp"
                v-model="otp"
                type="text"
                inputmode="numeric"
                autocomplete="one-time-code"
                required
                placeholder="6-digit code"
                class="h-11 bg-background"
              />
            </div>
          </div>

          <p
            v-if="sessionStore.error"
            class="mt-4 text-sm text-destructive"
            role="alert"
          >
            {{ sessionStore.error }}
          </p>

          <button
            type="submit"
            class="login-cta group relative mt-5 flex w-full items-center justify-center gap-2 overflow-hidden rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground transition-[transform,opacity] duration-150 ease-out hover:opacity-95 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50"
            :disabled="sessionStore.loading"
          >
            <Loader2 v-if="sessionStore.loading" class="size-4 animate-spin" />
            <template v-else>
              <span>Sign in</span>
              <ArrowRight
                class="size-4 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:translate-x-0.5"
                :stroke-width="2"
              />
            </template>
          </button>
        </form>
      </div>
    </div>
  </div>
</template>

<style scoped>
.login-brand {
  font-family: 'Plus Jakarta Sans', ui-sans-serif, system-ui, sans-serif;
}

.login-wash {
  background:
    radial-gradient(120% 80% at 10% -10%, color-mix(in oklch, var(--primary) 16%, transparent), transparent 55%),
    radial-gradient(90% 70% at 100% 100%, color-mix(in oklch, var(--primary) 10%, transparent), transparent 50%),
    linear-gradient(180deg, oklch(0.985 0.005 30) 0%, oklch(0.97 0.01 30) 100%);
}

.login-grid {
  background-image:
    linear-gradient(to right, color-mix(in oklch, var(--foreground) 5%, transparent) 1px, transparent 1px),
    linear-gradient(to bottom, color-mix(in oklch, var(--foreground) 5%, transparent) 1px, transparent 1px);
  background-size: 48px 48px;
  mask-image: radial-gradient(ellipse 70% 60% at 50% 45%, black, transparent);
}

.login-orb {
  filter: blur(64px);
  opacity: 0.45;
}

.login-orb-a {
  background: color-mix(in oklch, var(--primary) 35%, transparent);
  animation: loginFloat 12s ease-in-out infinite;
}

.login-orb-b {
  background: color-mix(in oklch, var(--primary) 22%, oklch(0.85 0.04 60));
  animation: loginFloat 16s ease-in-out infinite reverse;
}

.login-envelope {
  animation: loginFloat 14s ease-in-out infinite;
}

.login-panel {
  box-shadow:
    0 1px 0 color-mix(in oklch, white 70%, transparent) inset,
    0 18px 40px -28px color-mix(in oklch, var(--foreground) 28%, transparent);
}

.login-cta::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(120deg, transparent 30%, color-mix(in oklch, white 22%, transparent) 50%, transparent 70%);
  transform: translateX(-120%);
  transition: transform 0.55s cubic-bezier(0.23, 1, 0.32, 1);
}

.login-cta:hover::after {
  transform: translateX(120%);
}

@keyframes loginFloat {

  0%,
  100% {
    transform: translateY(0);
  }

  50% {
    transform: translateY(-12px);
  }
}

@media (prefers-reduced-motion: reduce) {

  .login-orb-a,
  .login-orb-b,
  .login-envelope {
    animation: none;
  }

  .login-cta::after {
    display: none;
  }
}
</style>

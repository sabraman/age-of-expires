import { createContext, useContext, useState, type ReactNode } from "react"
import { flushSync } from "react-dom"
import { useAuthActions } from "@convex-dev/auth/react"
import { useConvexAuth, useMutation, useQuery } from "convex/react"
import { useSignInWithUsernamePassword } from "@convex-dev/auth/methods/username-password/react"
import { ConvexError } from "convex/values"
import { EyeIcon, EyeOffIcon } from "lucide-react"
import { api } from "../../convex/_generated/api"
import { Button } from "./ui/button"
import { Field, FieldLabel, FieldDescription } from "./ui/field"
import { InputGroup, InputGroupInput, InputGroupAddon } from "./ui/input-group"
import { Input } from "./ui/input"

const SignOutContext = createContext<(() => void) | null>(null)

export function useSignOut() {
  const signOut = useContext(SignOutContext)
  if (!signOut) throw new Error("useSignOut requires an authenticated session")
  return signOut
}

function AuthenticatedSession({ children }: { children: ReactNode }) {
  const { signOut } = useAuthActions()
  const [leaving, setLeaving] = useState(false)

  async function leave() {
    // Unmount protected queries before the server revokes their session.
    // WebSocket updates can arrive before the sign-out HTTP response.
    flushSync(() => setLeaving(true))
    try {
      await signOut()
    } catch (error) {
      console.error("Sign-out failed", error)
      setLeaving(false)
    }
  }

  if (leaving) return <p role="status" className="m-auto text-sm text-muted-foreground">Выход…</p>
  return <SignOutContext.Provider value={leave}>{children}</SignOutContext.Provider>
}

export function SessionGate({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated } = useConvexAuth()
  const setup = useQuery(api.auth.needsSetup, isAuthenticated ? "skip" : {})
  if (isAuthenticated) return <AuthenticatedSession>{children}</AuthenticatedSession>
  if (isLoading || setup === undefined) {
    return <p role="status" className="m-auto text-sm text-muted-foreground">Подключение…</p>
  }
  return <SignIn initialSetup={setup} />
}

function SignIn({ initialSetup }: { initialSetup: boolean }) {
  const { signIn, pending } = useSignInWithUsernamePassword(api.auth)
  const setup = useMutation(api.auth.setup)
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  return (
    <main className="grid min-h-svh place-items-center px-5 py-10">
      <div className="w-full max-w-[340px]">
        <h1 className="mb-8 flex items-center gap-3 text-2xl font-semibold tracking-tight">
          <img src="/favicon.svg" width="36" height="36" alt="" />
          Age of Expires
        </h1>
        <form className="space-y-5"
          method="post"
          onSubmit={async event => {
            event.preventDefault()
            if (busy) return
            const data = new FormData(event.currentTarget)
            const password = String(data.get("password"))
            setBusy(true)
            setError("")
            try {
              if (initialSetup) await setup({ key: String(data.get("key")), password })
              const result = await signIn({ username: "inventory", password })
              if (result.status !== "complete") {
                setError(result.userError.error === "RATE_LIMITED"
                  ? "Слишком много попыток. Попробуйте позже."
                  : result.userError.error === "OTHER_ERROR"
                    ? "Не удалось подключиться к серверу. Попробуйте ещё раз."
                    : "Неверный пароль. Попробуйте ещё раз.")
              }
            } catch (err) {
              setError(err instanceof ConvexError ? String(err.data) : "Не удалось войти. Проверьте подключение.")
            } finally {
              setBusy(false)
            }
          }}>
          <input type="hidden" name="username" value="inventory" autoComplete="username" />
          {initialSetup && (
            <Field>
              <FieldLabel htmlFor="key">Ключ установки</FieldLabel>
              <Input nativeInput id="key" name="key" size="lg" type="password" autoComplete="off" required />
              <FieldDescription>Скопируйте APP_SETUP_KEY из файла .env</FieldDescription>
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="password">{initialSetup ? "Придумайте пароль" : "Пароль"}</FieldLabel>
            <InputGroup>
              <InputGroupInput nativeInput id="password" name="password" required minLength={initialSetup ? 12 : 1}
                maxLength={100} type={visible ? "text" : "password"} size="lg"
                autoComplete={initialSetup ? "new-password" : "current-password"}
                aria-invalid={error ? true : undefined} onChange={() => setError("")} />
              <InputGroupAddon align="inline-end">
                <Button type="button" variant="ghost" size="icon"
                  aria-label={visible ? "Скрыть пароль" : "Показать пароль"} onClick={() => setVisible(!visible)}>
                  {visible ? <EyeOffIcon /> : <EyeIcon />}
                </Button>
              </InputGroupAddon>
            </InputGroup>
            {initialSetup && <FieldDescription>От 12 символов</FieldDescription>}
          </Field>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" size="lg" className="w-full" loading={busy || pending}>
            {initialSetup ? "Сохранить и войти" : "Войти"}
          </Button>
        </form>
      </div>
    </main>
  )
}

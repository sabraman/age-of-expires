"use client"

import { useEffect, useRef, useState } from "react"
import { useMutation, useQuery } from "convex/react"
import { ConvexError } from "convex/values"
import { CheckIcon, CopyIcon, QrCodeIcon, SmartphoneIcon } from "lucide-react"
import QRCode from "qrcode"
import { api } from "../../convex/_generated/api"
import type { Id } from "../../convex/_generated/dataModel"
import { toast } from "@/lib/toast"
import { CameraViewfinder } from "./camera-scanner"
import { Button } from "./ui/button"
import {
  Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle,
} from "./ui/dialog"

type Channel = { key: string; pointId: Id<"points"> }
type Pair = Channel & { url: string; image: string }

function useChannel(channel: Channel | null) {
  const state = useQuery(api.scanner.status, channel
    ? { key: channel.key, pointId: channel.pointId }
    : "skip")
  const [expired, setExpired] = useState(0)
  const expires = state?.expires
  useEffect(() => {
    if (!expires) return
    const timer = setTimeout(() => setExpired(expires), Math.max(0, expires - Date.now()))
    return () => clearTimeout(timer)
  }, [expires])
  return expires && expires === expired ? null : state
}

export function usePhoneScanner(pointId: string | null) {
  const [pair, setPair] = useState<Pair | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const local = typeof window !== "undefined" && (
    location.protocol !== "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
  )
  const start = useMutation(api.scanner.start)
  const touch = useMutation(api.scanner.touch)
  const stop = useMutation(api.scanner.stop)
  const active = pair?.pointId === pointId ? pair : null
  const state = useChannel(active)
  const connected = Boolean(state?.phone)

  useEffect(() => {
    if (!pair) return
    const { key, pointId } = pair
    return () => { void stop({ key, pointId }).catch(() => {}) }
  }, [pair, stop])

  useEffect(() => {
    if (pair && (!active || state === null)) {
      setPair(null)
      setOpen(false)
      if (active) toast.info("Подключение завершено")
    }
  }, [active, pair, state])

  useEffect(() => {
    if (!active || !connected) return
    setOpen(false)
    const { key, pointId } = active
    const timer = setInterval(() => {
      void touch({ key, pointId }).catch(() => toast.error("Нет связи с сервером"))
    }, 25_000)
    return () => clearInterval(timer)
  }, [active, connected, touch])

  async function show() {
    if (!pointId || busy) return
    if (active || local) return setOpen(true)
    setBusy(true)
    try {
      const key = crypto.randomUUID()
      const channel = { key, pointId: pointId as Id<"points"> }
      const url = new URL("/scan", window.location.origin)
      url.searchParams.set("point", pointId)
      url.hash = "scanner=" + key
      const image = await QRCode.toDataURL(url.href, { width: 320, margin: 4 })
      await start(channel)
      setPair({ ...channel, url: url.href, image })
      setOpen(true)
    } catch {
      toast.error("Не удалось подключить сканер. Проверьте соединение и HTTPS.")
    } finally {
      setBusy(false)
    }
  }

  return {
    active, connected, busy, open, show, local, pending: state?.pending,
    close() {
      setOpen(false)
      if (!connected) setPair(null)
    },
    disconnect() {
      setOpen(false)
      setPair(null)
    },
    async received(id: string) {
      if (!active) return
      try {
        await touch({ key: active.key, pointId: active.pointId, received: id })
      } catch {
        toast.error("Не удалось подтвердить получение кода")
      }
    },
  }
}

export type PhoneScanner = ReturnType<typeof usePhoneScanner>

export function MobileHelperButton({ scanner, name }: { scanner: PhoneScanner; name?: string }) {
  const { active, connected, local } = scanner
  return (
    <>
      <Button size="sm" loading={scanner.busy} onClick={() => void scanner.show()}>
        {connected ? <SmartphoneIcon /> : <QrCodeIcon />}
        {connected ? "Телефон подключён" : "Подключить телефон"}
      </Button>
      <Dialog open={scanner.open} onOpenChange={open => { if (!open) scanner.close() }}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{connected ? "Телефон подключён" : "Телефон как сканер"}</DialogTitle>
            <DialogDescription>
              {local
                ? "Откройте приложение на компьютере и телефоне по одному HTTPS-адресу."
                : connected
                ? `Сканируйте штрихкоды на телефоне. Товар появится в форме для точки «${name}».`
                : `Наведите камеру телефона на QR-код и войдите в приложение. Товары появятся на компьютере в форме для точки «${name}».`}
            </DialogDescription>
          </DialogHeader>
          {(active || local) && !connected && (
            <DialogPanel className="flex flex-col items-center gap-2 text-sm">
              {!active ? (
                <p className="text-warning-foreground">
                  Для Docker укажите общий адрес в PUBLIC_ORIGIN, настройте HTTPS и пересоберите приложение. Инструкция в docs/self-hosting.md.
                </p>
              ) : (
                <>
                  <img className="size-60" src={active.image} alt="QR-код для подключения телефона" />
                  <p className="text-muted-foreground">Код действует 2 минуты</p>
                </>
              )}
            </DialogPanel>
          )}
          <DialogFooter>
            {connected ? (
              <Button variant="outline" onClick={scanner.disconnect}>Отключить телефон</Button>
            ) : active && !local ? (
              <Button variant="outline" onClick={async () => {
                try {
                  await navigator.clipboard.writeText(active.url)
                  toast.success("Ссылка скопирована")
                } catch {
                  toast.error("Не удалось скопировать ссылку")
                }
              }}><CopyIcon /> Скопировать ссылку</Button>
            ) : null}
            <Button variant="ghost" onClick={scanner.close}>Закрыть</Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  )
}

export function PhoneCamera({ channel, name }: { channel: Channel; name: string }) {
  const { key, pointId } = channel
  const [phone] = useState(() => {
    const id = sessionStorage.getItem("phone-scanner") || crypto.randomUUID()
    sessionStorage.setItem("phone-scanner", id)
    return id
  })
  const connect = useMutation(api.scanner.connect)
  const stop = useMutation(api.scanner.stop)
  const send = useMutation(api.scanner.send)
  const touch = useMutation(api.scanner.touch)
  const state = useChannel(channel)
  const [error, setError] = useState("")
  const [sent, setSent] = useState("")
  const [sending, setSending] = useState(false)
  const locked = useRef(false)

  useEffect(() => {
    void connect({ key, pointId, phone }).catch(err => {
      setError(err instanceof ConvexError ? String(err.data) : "Не удалось подключиться к компьютеру")
    })
  }, [connect, key, pointId, phone])

  const connected = state?.phone === phone
  useEffect(() => {
    if (!connected) return
    const timer = setInterval(() => {
      void touch({ key, pointId, phone }).catch(() => toast.error("Нет связи с сервером"))
    }, 25_000)
    return () => clearInterval(timer)
  }, [connected, key, phone, pointId, touch])

  async function scan(code: string) {
    if (locked.current) return
    locked.current = true
    setSending(true)
    try {
      await send({ key, pointId, phone, code, id: crypto.randomUUID() })
      setSent(code)
    } catch (err) {
      locked.current = false
      toast.error(err instanceof ConvexError ? String(err.data) : "Код не отправлен. Повторите сканирование.")
    } finally {
      setSending(false)
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-lg flex-col gap-4 px-4 pt-6 pb-24">
      <h1 className="text-xl font-semibold">{name}</h1>
      {error || state === null ? (
        <p role="alert">{error || "Связь с компьютером завершена. Отсканируйте новый QR-код."}</p>
      ) : !connected ? (
        <p role="status">Подключение…</p>
      ) : sending ? (
        <p role="status">Отправка кода…</p>
      ) : state?.pending || sent ? (
        <>
          <p role="status" className="flex items-center gap-2 text-primary"><CheckIcon />{state?.pending ? "Код отправлен. Завершите ввод на компьютере." : "Код принят на компьютере"}</p>
          <p className="break-all font-mono text-sm">{state?.pending?.code ?? sent}</p>
          <Button size="lg" disabled={Boolean(state?.pending)} onClick={() => { locked.current = false; setSent("") }}>Следующий товар</Button>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">Товар появится на компьютере. Укажите там срок годности и нажмите «Добавить».</p>
          <div className="relative aspect-square overflow-hidden rounded-xl bg-black">
            <CameraViewfinder compact className="h-full w-full" onScanned={code => void scan(code)} />
          </div>
        </>
      )}
      <Button variant="outline" onClick={async () => {
        if (connected) {
          try {
            await stop({ key, pointId })
          } catch {
            toast.error("Не удалось отключиться. Проверьте соединение.")
            return
          }
        }
        window.location.replace("/scan?point=" + encodeURIComponent(pointId))
      }}>{connected ? "Отключиться" : "Открыть сканер на телефоне"}</Button>
    </main>
  )
}

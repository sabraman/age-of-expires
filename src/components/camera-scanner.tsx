"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { BrowserMultiFormatReader } from "@zxing/browser"
import { BarcodeFormat, DecodeHintType } from "@zxing/library"
import {
  CameraIcon,
  FlashlightIcon,
  FlashlightOffIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { getAppSettings } from "@/lib/settings"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"

let sharedAudioCtx: AudioContext | null = null

export function unlockScannerAudio(): void {
  getAudioContext()
}

function getAudioContext(): AudioContext | null {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext
    if (!AudioCtx) return null
    if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
      sharedAudioCtx = new AudioCtx()
    }
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx.resume()
    }
    return sharedAudioCtx
  } catch {
    return null
  }
}

/** Audio beep and haptic feedback on successful scan like a physical scanner. */
export function playScanFeedback(): void {
  if (!getAppSettings().scanSound) return
  try {
    const ctx = getAudioContext()
    if (ctx) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = "sine"
      osc.frequency.setValueAtTime(1400, ctx.currentTime)
      gain.gain.setValueAtTime(0.22, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.11)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start()
      osc.stop(ctx.currentTime + 0.11)
    }
  } catch {
    // audio context might be restricted
  }

  try {
    navigator.vibrate?.([55])
  } catch {
    // vibration not supported
  }
}

/** Low double-beep and long vibration when barcode is not found in catalog. */
export function playErrorFeedback(): void {
  if (!getAppSettings().scanSound) return
  try {
    const ctx = getAudioContext()
    if (ctx) {
      const t = ctx.currentTime

      const osc1 = ctx.createOscillator()
      const gain1 = ctx.createGain()
      osc1.type = "sawtooth"
      osc1.frequency.setValueAtTime(400, t)
      gain1.gain.setValueAtTime(0.18, t)
      gain1.gain.exponentialRampToValueAtTime(0.01, t + 0.09)
      osc1.connect(gain1)
      gain1.connect(ctx.destination)
      osc1.start(t)
      osc1.stop(t + 0.09)

      const osc2 = ctx.createOscillator()
      const gain2 = ctx.createGain()
      osc2.type = "sawtooth"
      osc2.frequency.setValueAtTime(320, t + 0.12)
      gain2.gain.setValueAtTime(0.18, t + 0.12)
      gain2.gain.exponentialRampToValueAtTime(0.01, t + 0.22)
      osc2.connect(gain2)
      gain2.connect(ctx.destination)
      osc2.start(t + 0.12)
      osc2.stop(t + 0.22)
    }
  } catch {
    // audio context might be restricted
  }

  try {
    navigator.vibrate?.([90, 50, 120])
  } catch {
    // vibration not supported
  }
}

function humanCameraError(error: unknown): string {
  const text = String(error)
  if (/NotAllowedError|Permission/i.test(text)) {
    return "Доступ к камере заблокирован. Разрешите камеру в настройках браузера."
  }
  if (/NotFoundError|Overconstrained/i.test(text)) {
    return "Камера не найдена на этом устройстве."
  }
  if (/NotReadableError|TrackStart/i.test(text)) {
    return "Камера занята другим приложением."
  }
  if (typeof window !== "undefined" && !window.isSecureContext) {
    return "Камера в браузере требует HTTPS. Откройте по адресу https://..."
  }
  return "Не удалось запустить камеру. Нажмите, чтобы попробовать снова."
}

type CameraState = "starting" | "live" | "sleeping" | "error"

/**
 * Standalone Camera Barcode Scanner View:
 * - Warm stream (instant 0ms resume between scans)
 * - Auto-recovery after phone lock/unlock or tab switch (`visibilitychange` / `pageshow` / `track.ended`)
 * - Clean corner-bracket reticle adapted for both compact embedded view and fullscreen modal
 */
export function CameraViewfinder({
  onScanned,
  onClose,
  continuous = false,
  paused = false,
  compact = false,
  className = "",
}: {
  onScanned: (code: string) => void
  onClose?: () => void
  continuous?: boolean
  /** Keep camera stream warm without decoding frames (instant resume on next scan). */
  paused?: boolean
  /** Embedded compact layout (no fullscreen safe-area padding or forced min-height). */
  compact?: boolean
  className?: string
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const videoTrackRef = useRef<MediaStreamTrack | null>(null)
  const animFrameRef = useRef<number | null>(null)
  const stopScannerRef = useRef<(() => void) | null>(null)
  const initPromiseRef = useRef<Promise<void> | null>(null)
  const unmountedRef = useRef(false)

  const lastScannedCodeRef = useRef<string>("")
  const lastScannedTimeRef = useRef<number>(0)
  const resumeAtRef = useRef<number>(0)
  const pendingWeakRef = useRef<{ code: string; at: number } | null>(null)

  const [status, setStatus] = useState<CameraState>("starting")
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [flash, setFlash] = useState(false)
  const [torchSupported, setTorchSupported] = useState(false)
  const [torchOn, setTorchOn] = useState(false)

  const scannedCallbackRef = useRef(onScanned)
  const closeCallbackRef = useRef(onClose)
  const continuousRef = useRef(continuous)
  const pausedRef = useRef(paused)

  const stopResources = useCallback(() => {
    stopScannerRef.current?.()
    stopScannerRef.current = null
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current)
      animFrameRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        track.onended = null
        track.stop()
      })
      streamRef.current = null
    }
    videoTrackRef.current = null
    const video = videoRef.current
    if (video) {
      video.pause()
      video.srcObject = null
    }
    setTorchOn(false)
  }, [])

  const onBarcodeDetected = useCallback((code: string, format?: string) => {
    const clean = code.trim()
    if (!clean) return
    const now = Date.now()

    if (now < resumeAtRef.current) return

    // Weak 1D formats (Code 39 / Code 128) can false-trigger on blurry edges;
    // require two matching consecutive frames within 700ms before accepting.
    const fmt = (format ?? "").toLowerCase()
    if (fmt === "code_39" || fmt === "code_128") {
      const prev = pendingWeakRef.current
      if (!prev || prev.code !== clean || now - prev.at > 700) {
        pendingWeakRef.current = { code: clean, at: now }
        return
      }
      pendingWeakRef.current = null
    }

    // Debounce duplicate scans within 1.8s
    if (
      clean === lastScannedCodeRef.current &&
      now - lastScannedTimeRef.current < 1800
    ) {
      return
    }

    lastScannedCodeRef.current = clean
    lastScannedTimeRef.current = now

    playScanFeedback()
    setFlash(true)
    window.setTimeout(() => setFlash(false), 260)

    scannedCallbackRef.current(clean)

    if (!continuousRef.current) {
      closeCallbackRef.current?.()
    }
  }, [])

  const startScanningLoop = useCallback(
    (video: HTMLVideoElement): (() => void) | undefined => {
      const hasNativeDetector =
        typeof window !== "undefined" && "BarcodeDetector" in window

      if (hasNativeDetector) {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const detector = new (window as any).BarcodeDetector({
            formats: [
              "ean_13",
              "ean_8",
              "code_128",
              "code_39",
              "upc_a",
              "upc_e",
              "qr_code",
              "data_matrix",
            ],
          })

          let isProcessing = false
          let stopped = false
          const scanFrame = async () => {
            if (stopped || unmountedRef.current) return
            if (
              !pausedRef.current &&
              !document.hidden &&
              !isProcessing &&
              video.readyState >= 2 &&
              !video.paused &&
              !video.ended
            ) {
              isProcessing = true
              try {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const barcodes = await detector.detect(video)
                if (barcodes && barcodes.length > 0 && barcodes[0].rawValue) {
                  onBarcodeDetected(barcodes[0].rawValue, barcodes[0].format)
                }
              } catch {
                // ignore single-frame detect errors
              } finally {
                isProcessing = false
              }
            }
            if (!stopped && !unmountedRef.current) {
              animFrameRef.current = requestAnimationFrame(scanFrame)
            }
          }

          animFrameRef.current = requestAnimationFrame(scanFrame)
          return () => {
            stopped = true
            if (animFrameRef.current) {
              cancelAnimationFrame(animFrameRef.current)
              animFrameRef.current = null
            }
          }
        } catch {
          // Native detector init failed, fallback to ZXing
        }
      }

      const hints = new Map()
      hints.set(DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.EAN_13,
        BarcodeFormat.EAN_8,
        BarcodeFormat.CODE_128,
        BarcodeFormat.CODE_39,
        BarcodeFormat.UPC_A,
        BarcodeFormat.UPC_E,
        BarcodeFormat.QR_CODE,
        BarcodeFormat.DATA_MATRIX,
      ])
      hints.set(DecodeHintType.TRY_HARDER, false)

      const reader = new BrowserMultiFormatReader(hints)
      const canvas = document.createElement("canvas")
      const ctx = canvas.getContext("2d", { willReadFrequently: true })

      let isDecoding = false
      let tick = 0
      const interval = window.setInterval(() => {
        if (unmountedRef.current || pausedRef.current || document.hidden) return
        if (isDecoding || video.readyState < 2 || video.paused || video.ended) {
          return
        }

        const vw = video.videoWidth
        const vh = video.videoHeight
        if (!vw || !vh || !ctx) return

        isDecoding = true
        tick += 1
        try {
          const useCenterCrop = tick % 3 !== 0
          if (useCenterCrop) {
            const cw = Math.round(vw * 0.76)
            const ch = Math.round(vh * 0.56)
            const sx = Math.round((vw - cw) / 2)
            const sy = Math.round((vh - ch) / 2)
            canvas.width = cw
            canvas.height = ch
            ctx.drawImage(video, sx, sy, cw, ch, 0, 0, cw, ch)
          } else {
            canvas.width = vw
            canvas.height = vh
            ctx.drawImage(video, 0, 0, vw, vh)
          }

          try {
            const result = reader.decodeFromCanvas(canvas)
            if (result && result.getText()) {
              const fmt = result.getBarcodeFormat()
              const fmtName =
                fmt === BarcodeFormat.CODE_39
                  ? "code_39"
                  : fmt === BarcodeFormat.CODE_128
                    ? "code_128"
                    : undefined
              onBarcodeDetected(result.getText(), fmtName)
            }
          } catch {
            // Normal when frame has no barcode
          }
        } finally {
          isDecoding = false
        }
      }, 100)

      return () => window.clearInterval(interval)
    },
    [onBarcodeDetected],
  )

  const startCamera = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (initPromiseRef.current) return initPromiseRef.current

      const run = (async () => {
        const video = videoRef.current
        if (!video || unmountedRef.current) return

        if (!navigator.mediaDevices?.getUserMedia) {
          setErrorMsg(
            window.isSecureContext
              ? "Браузер не поддерживает доступ к камере."
              : "Камера требует HTTPS-соединения.",
          )
          setStatus("error")
          return
        }

        stopResources()
        setErrorMsg(null)
        setStatus("starting")

        try {
          let stream: MediaStream
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: false,
              video: {
                facingMode: { ideal: "environment" },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
            })
          } catch {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: false,
              video: true,
            })
          }

          if (unmountedRef.current) {
            stream.getTracks().forEach((track) => track.stop())
            return
          }

          streamRef.current = stream
          const videoTrack = stream.getVideoTracks()[0] ?? null
          videoTrackRef.current = videoTrack

          if (videoTrack) {
            // Detect OS-killed camera tracks (common after phone screen lock).
            videoTrack.onended = () => {
              if (!unmountedRef.current) {
                setStatus("sleeping")
              }
            }
            try {
              const caps = videoTrack.getCapabilities?.() as
                | (MediaTrackCapabilities & {
                    torch?: boolean
                    focusMode?: string[]
                  })
                | undefined
              setTorchSupported(Boolean(caps?.torch))
              if (caps?.focusMode?.includes("continuous")) {
                await videoTrack.applyConstraints({
                  advanced: [
                    { focusMode: "continuous" } as MediaTrackConstraintSet,
                  ],
                })
              }
            } catch {
              // capabilities or constraints unsupported
            }
          }

          video.muted = true
          video.defaultMuted = true
          video.playsInline = true
          video.setAttribute("playsinline", "true")
          video.setAttribute("webkit-playsinline", "true")
          video.srcObject = stream

          await new Promise<void>((resolve) => {
            if (video.readyState >= 2) {
              resolve()
            } else {
              video.onloadedmetadata = () => resolve()
            }
          })

          if (unmountedRef.current) return

          try {
            await video.play()
          } catch {
            // Safari may block autoplay after background resume — show 1-tap resume overlay.
            setStatus("sleeping")
            return
          }

          setStatus("live")
          resumeAtRef.current = Date.now() + 120
          stopScannerRef.current = startScanningLoop(video) ?? null
        } catch (err) {
          if (unmountedRef.current) return
          if (opts?.silent) {
            // Background wake failed (e.g. iOS needs user tap) -> clean 1-tap button instead of scary error toast.
            setStatus("sleeping")
          } else {
            const msg = humanCameraError(err)
            setErrorMsg(msg)
            setStatus("error")
          }
        }
      })()

      initPromiseRef.current = run
      try {
        await run
      } finally {
        initPromiseRef.current = null
      }
    },
    [startScanningLoop, stopResources],
  )

  const ensureCameraAlive = useCallback(
    async (silent = true) => {
      if (unmountedRef.current || document.hidden || pausedRef.current) return
      const track = videoTrackRef.current
      const video = videoRef.current
      if (!track || track.readyState !== "live" || !video?.srcObject) {
        await startCamera({ silent })
        return
      }
      if (video.paused || video.ended) {
        try {
          await video.play()
          setStatus("live")
        } catch {
          await startCamera({ silent })
        }
      }
    },
    [startCamera],
  )

  // Keep refs updated + revive track automatically when resuming from pause
  useEffect(() => {
    const wasPaused = pausedRef.current
    scannedCallbackRef.current = onScanned
    closeCallbackRef.current = onClose
    continuousRef.current = continuous
    pausedRef.current = paused

    if (wasPaused && !paused) {
      lastScannedCodeRef.current = ""
      lastScannedTimeRef.current = 0
      pendingWeakRef.current = null
      resumeAtRef.current = Date.now() + 180
      void ensureCameraAlive(true)
    }
  }, [onScanned, onClose, continuous, paused, ensureCameraAlive])

  // Mount camera & recover automatically after phone lock/unlock or app switch
  useEffect(() => {
    unmountedRef.current = false
    void startCamera()

    const handleWake = () => {
      if (!document.hidden && !pausedRef.current) {
        window.setTimeout(() => {
          void ensureCameraAlive(true)
        }, 120)
      }
    }

    document.addEventListener("visibilitychange", handleWake)
    window.addEventListener("pageshow", handleWake)
    window.addEventListener("focus", handleWake)

    return () => {
      unmountedRef.current = true
      document.removeEventListener("visibilitychange", handleWake)
      window.removeEventListener("pageshow", handleWake)
      window.removeEventListener("focus", handleWake)
      stopResources()
    }
  }, [startCamera, ensureCameraAlive, stopResources])

  async function toggleTorch() {
    const track = videoTrackRef.current
    if (!track) return
    const next = !torchOn
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      })
      setTorchOn(next)
    } catch {
      toast.error("Фонарик недоступен на этом устройстве")
      setTorchSupported(false)
    }
  }

  return (
    <div
      className={cn(
        "relative h-full w-full overflow-hidden bg-zinc-950 select-none",
        !compact && "min-h-[280px]",
        className,
      )}
    >
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className={cn(
          "absolute inset-0 h-full w-full object-cover transition-opacity duration-200",
          status === "live" ? "opacity-100" : "opacity-0",
        )}
      />

      {/* Starting overlay */}
      {status === "starting" && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-zinc-950/90 text-white">
          <Spinner className="size-5 text-white/80" />
          <span className="text-xs font-medium text-white/75">
            Включаем камеру…
          </span>
        </div>
      )}

      {/* Sleeping / post-lock 1-tap wake overlay */}
      {status === "sleeping" && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-zinc-950/90 p-5 text-center text-white">
          <p className="text-sm font-medium text-white/90">
            Камера уснула после блокировки
          </p>
          <Button
            size="lg"
            onClick={() => {
              unlockScannerAudio()
              void startCamera({ silent: false })
            }}
          >
            <RefreshCwIcon />
            Включить камеру
          </Button>
        </div>
      )}

      {/* Error overlay */}
      {status === "error" && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-zinc-950 p-5 text-center text-white">
          <p role="alert" className="max-w-xs text-sm font-medium text-white">
            {errorMsg}
          </p>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              onClick={() => {
                unlockScannerAudio()
                void startCamera({ silent: false })
              }}
            >
              <RefreshCwIcon />
              Повторить
            </Button>
            {onClose && (
              <Button
                variant="outline"
                size="sm"
                onClick={onClose}
                className="border-zinc-700 bg-zinc-900 text-white hover:bg-zinc-800"
              >
                Закрыть
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Live viewfinder UI */}
      {status === "live" && (
        <>
          {/* Soft green flash on successful scan */}
          <div
            className={cn(
              "pointer-events-none absolute inset-0 bg-emerald-400/25 transition-opacity duration-200",
              flash ? "opacity-100" : "opacity-0",
            )}
          />

          {/* Clean corner-bracket reticle (never overflows or collides with controls) */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center px-8 py-12">
            <div
              className={cn(
                "relative w-full max-w-[260px] transition-transform duration-150",
                compact ? "h-[58%] max-h-32" : "h-44",
                flash && "scale-[1.03]",
              )}
            >
              <span
                className={cn(
                  "absolute top-0 left-0 size-6 rounded-tl-xl border-t-[3px] border-l-[3px] transition-colors",
                  flash ? "border-emerald-400" : "border-white/90",
                )}
              />
              <span
                className={cn(
                  "absolute top-0 right-0 size-6 rounded-tr-xl border-t-[3px] border-r-[3px] transition-colors",
                  flash ? "border-emerald-400" : "border-white/90",
                )}
              />
              <span
                className={cn(
                  "absolute bottom-0 left-0 size-6 rounded-bl-xl border-b-[3px] border-l-[3px] transition-colors",
                  flash ? "border-emerald-400" : "border-white/90",
                )}
              />
              <span
                className={cn(
                  "absolute right-0 bottom-0 size-6 rounded-br-xl border-r-[3px] border-b-[3px] transition-colors",
                  flash ? "border-emerald-400" : "border-white/90",
                )}
              />
            </div>
          </div>

          {/* Top Controls */}
          <div
            className={cn(
              "absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-2",
              compact
                ? "p-2.5"
                : "px-4 pt-[max(1rem,env(safe-area-inset-top))]",
            )}
          >
            {torchSupported ? (
              <button
                type="button"
                aria-label={torchOn ? "Выключить фонарик" : "Включить фонарик"}
                aria-pressed={torchOn}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-full font-medium backdrop-blur-md transition-colors",
                  compact ? "h-8 px-3 text-xs" : "min-h-10 px-4 text-xs",
                  torchOn
                    ? "bg-amber-400 text-zinc-950"
                    : "bg-black/55 text-white hover:bg-black/70",
                )}
                onClick={() => void toggleTorch()}
              >
                {torchOn ? (
                  <FlashlightIcon className="size-3.5" />
                ) : (
                  <FlashlightOffIcon className="size-3.5" />
                )}
                <span>Свет</span>
              </button>
            ) : (
              <span />
            )}

            {onClose && (
              <button
                type="button"
                aria-label={compact ? "Свернуть камеру" : "Закрыть сканер"}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-black/55 font-medium text-white backdrop-blur-md transition-colors hover:bg-black/70",
                  compact ? "h-8 px-3 text-xs" : "min-h-10 px-4 text-xs",
                )}
                onClick={onClose}
              >
                <XIcon className="size-3.5" />
                <span>{compact ? "Свернуть" : "Закрыть"}</span>
              </button>
            )}
          </div>

          {/* Subtle bottom pill hint */}
          <div
            className={cn(
              "pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center",
              compact
                ? "pb-2.5"
                : "pb-[max(1.5rem,env(safe-area-inset-bottom))]",
            )}
          >
            <span className="rounded-full bg-black/50 px-3 py-1 text-[11px] font-medium text-white/90 backdrop-blur-md">
              Наведите камеру на штрихкод или Data Matrix
            </span>
          </div>
        </>
      )}
    </div>
  )
}

/** Camera Scan Button that opens the fullscreen viewfinder modal. */
export function CameraScanButton({
  onScanned,
  className = "",
  label,
}: {
  onScanned: (code: string) => void
  className?: string
  label?: string
}) {
  const [open, setOpen] = useState(false)

  return (
    <>
      <Button
        variant={label ? "default" : "outline"}
        size={label ? "sm" : "icon-sm"}
        className={className || undefined}
        title="Сканировать штрихкод камерой"
        aria-label={label ?? "Сканировать штрихкод камерой"}
        onClick={() => {
          getAudioContext()
          setOpen(true)
        }}
      >
        <CameraIcon />
        {label && <span>{label}</span>}
      </Button>

      {open && (
        <div className="fixed inset-0 z-50 flex h-dvh w-screen flex-col bg-black">
          <CameraViewfinder
            className="flex-1"
            onScanned={(code) => {
              onScanned(code)
              setOpen(false)
            }}
            onClose={() => setOpen(false)}
          />
        </div>
      )}
    </>
  )
}

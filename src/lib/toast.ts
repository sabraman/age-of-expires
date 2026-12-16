import { toastManager } from "@/components/ui/toast"

type ToastType = "success" | "error" | "info" | "warning" | "loading"

export interface ToastOptions {
  id?: string
  description?: string
  timeout?: number
}

function show(type: ToastType, title: string, options?: ToastOptions): string {
  const timeout =
    options?.timeout ??
    (type === "loading" ? 0 : type === "error" ? 4500 : 3000)

  if (options?.id) {
    toastManager.update(options.id, {
      title,
      description: options.description,
      type,
      timeout,
    })
    return options.id
  }

  return toastManager.add({
    title,
    description: options?.description,
    type,
    timeout,
  })
}

export const toast = {
  success: (title: string, options?: ToastOptions) =>
    show("success", title, options),
  error: (title: string, options?: ToastOptions) =>
    show("error", title, options),
  info: (title: string, options?: ToastOptions) =>
    show("info", title, options),
  warning: (title: string, options?: ToastOptions) =>
    show("warning", title, options),
  loading: (title: string, options?: ToastOptions) =>
    show("loading", title, options),
  dismiss: (id?: string) => {
    if (id) toastManager.close(id)
  },
}

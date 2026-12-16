import { createRouter as createTanStackRouter } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  const router = createTanStackRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
    defaultNotFoundComponent: () => (
      <div className="flex min-h-[60vh] flex-col items-center justify-center px-4 text-center">
        <span className="text-4xl mb-3">🔍</span>
        <h1 className="text-xl font-semibold text-foreground tracking-tight sm:text-2xl">
          Страница не найдена
        </h1>
        <p className="mt-2 text-sm text-muted-foreground max-w-sm">
          Запрошенный адрес не существует или страница была перемещена.
        </p>
        <a
          href="/"
          className="mt-5 inline-flex items-center justify-center rounded-lg bg-foreground px-4 py-2 text-xs font-medium text-background transition-colors hover:bg-foreground/90"
        >
          Вернуться на главную
        </a>
      </div>
    ),
  })

  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}

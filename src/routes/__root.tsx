import { HeadContent, Link, Scripts, createRootRoute } from '@tanstack/react-router'
import { ConvexAuthProvider } from '@convex-dev/auth/react'
import { api } from '../../convex/_generated/api'
import { SessionGate } from '@/components/sign-in'
import { SearchXIcon, ServerOffIcon } from 'lucide-react'

import appCss from '../styles.css?url'
import { AppNav } from '@/components/app-nav'
import { ConnectionStatus } from '@/components/connection-status'
import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { AnchoredToastProvider, ToastProvider } from '@/components/ui/toast'
import { getConvexClient } from '@/lib/client'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
      { name: 'color-scheme', content: 'light' },
      { name: 'theme-color', content: '#ffffff' },
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
      { name: 'apple-mobile-web-app-title', content: 'Age of Expires' },
      { name: 'mobile-web-app-capable', content: 'yes' },
      { title: 'Age of Expires — Сроки годности' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
      { rel: 'apple-touch-icon', href: '/icon-180.png' },
      { rel: 'manifest', href: '/manifest.json' },
    ],
  }),
  notFoundComponent: NotFoundPage,
  shellComponent: RootDocument,
})

function NotFoundPage() {
  return (
    <Empty className="min-h-[65vh]">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SearchXIcon />
        </EmptyMedia>
        <EmptyTitle>Страница не найдена</EmptyTitle>
        <EmptyDescription>
          Запрошенный адрес не существует или страница была перемещена.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button render={<Link to="/" />}>Вернуться на главную</Button>
      </EmptyContent>
    </Empty>
  )
}

function RootDocument({ children }: { children: React.ReactNode }) {
  const convexClient = getConvexClient()
  return (
    <html lang="ru">
      <head>
        <HeadContent />
      </head>
      <body className="relative">
        <ToastProvider position="top-center" timeout={3000}>
          <AnchoredToastProvider>
            <div className="isolate relative flex min-h-svh flex-col">
              {convexClient ? (
                <ConvexAuthProvider client={convexClient} api={api.auth}>
                  <SessionGate>
                    <AppNav />
                    <ConnectionStatus />
                    <div className="flex-1">{children}</div>
                  </SessionGate>
                </ConvexAuthProvider>
              ) : (
                <ConvexMissingNotice />
              )}
            </div>
          </AnchoredToastProvider>
        </ToastProvider>
        <Scripts />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              if ('serviceWorker' in navigator) {
                window.addEventListener('load', () => {
                  navigator.serviceWorker.register('/sw.js').catch(console.error);
                });
              }
            `,
          }}
        />
      </body>
    </html>
  )
}

function ConvexMissingNotice() {
  return (
    <Empty className="min-h-svh">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ServerOffIcon />
        </EmptyMedia>
        <EmptyTitle>Backend не подключён</EmptyTitle>
        <EmptyDescription>
          Не задан <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">VITE_CONVEX_URL</code>.
          Задайте его в переменных сборки или в <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">.env.local</code>,
          пересоберите и обновите страницу.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button render={<Link to="/" />}>Обновить страницу</Button>
      </EmptyContent>
    </Empty>
  )
}

import { defineConfig, type Plugin } from 'vite'
import { devtools } from '@tanstack/devtools-vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import { nitro } from 'nitro/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import basicSsl from '@vitejs/plugin-basic-ssl'
import os from 'node:os'

function getLanIp(): string {
  const nets = os.networkInterfaces()
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal && net.address.startsWith('192.168.')) {
        return net.address
      }
    }
  }
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address
      }
    }
  }
  return 'localhost'
}

function lanIpPlugin(): Plugin {
  return {
    name: 'lan-ip-endpoint',
    configureServer(server) {
      server.middlewares.use('/api/lan-ip', (_req, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ ip: getLanIp() }))
      })
    },
  }
}

const config = defineConfig({
  resolve: { tsconfigPaths: true },
  server: {
    host: 'localhost',
    port: 3001,
  },
  plugins: [
    devtools(),
    tailwindcss(),
    basicSsl(),
    lanIpPlugin(),
    tanstackStart(),
    nitro({
      serverEntry: false,
      serverDir: false,
      ignore: ['server.ts'],
    }),
    viteReact(),
  ],
})

export default config

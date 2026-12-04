import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, loadEnv, type Plugin } from 'vite'

function brandHtml(env: Record<string, string>): Plugin {
  const name = env.SITE_NAME || 'Native1API'
  const site = (env.SITE_URL || 'https://native1api.com').replace(/\/+$/, '')
  return {
    name: 'brand-html',
    transformIndexHtml(html) {
      let next = html.replaceAll('%SITE_NAME%', name).replaceAll('%SITE_URL%', site)
      if (name !== 'Native1API') {
        next = next.replaceAll('Native1API', name)
      }
      if (site !== 'https://native1api.com') {
        next = next.replaceAll('https://native1api.com', site)
      }
      return next
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [
      react(),
      tailwindcss(),
      brandHtml(env),
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) return
          const distDir = path.resolve(__dirname, 'dist')
          const srcAssets = path.resolve(__dirname, 'src/assets')
          const distAssets = path.resolve(distDir, 'src/assets')
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true })
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  }
})

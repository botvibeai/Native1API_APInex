import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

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
  const brandName = (env.SITE_NAME || 'Native1API').trim() || 'Native1API'
  const shortName = brandName.slice(0, 12)

  return {
    plugins: [
      react(),
      tailwindcss(),
      brandHtml(env),
      VitePWA({
        registerType: 'autoUpdate',
        devOptions: {
          enabled: true,
          type: 'module',
        },
        includeAssets: [
          'favicon.png',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
          'fonts/*.woff2',
          'brand/*.png',
        ],
        manifest: {
          id: '/',
          name: `${brandName} — Unified AI Gateway`,
          short_name: shortName,
          description:
            'Unified multi-protocol AI gateway and LLM gateway for over 50 AI models including Claude, GPT, Gemini, and DeepSeek.',
          theme_color: '#1c1f24',
          background_color: '#1c1f24',
          display: 'standalone',
          orientation: 'any',
          scope: '/',
          start_url: '/',
          categories: ['developer', 'productivity', 'utilities'],
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [
            /^\/api(?:\/|$|\?)/,
            /^\/v1(?:\/|$|\?)/,
            /^\/i(?:\/|$|\?)/,
            /^\/admin(?:\/|$|\?)/,
            /^\/robots\.txt$/,
            /^\/sitemap\.xml$/,
            /^\/llms(?:-full)?\.txt$/,
          ],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'StaleWhileRevalidate',
              options: {
                cacheName: 'google-fonts-stylesheets',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-webfonts',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /\/(?:brand|pwa-|apple-touch-icon).*\.(?:png|svg|webp)$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'native1api-brand-assets',
                expiration: {
                  maxEntries: 40,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
              },
            },
          ],
        },
      }),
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

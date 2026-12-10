import { defineConfig } from 'vite'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import { handleImageRequest } from './server/imageOptimizer.js'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    {
      name: 'local-image-optimizer',
      configureServer(server) {
        server.middlewares.use('/api/image', (req, res) => {
          void handleImageRequest(req, res)
        })
      },
      configurePreviewServer(server) {
        server.middlewares.use('/api/image', (req, res) => {
          void handleImageRequest(req, res)
        })
      },
    },
  ],
})

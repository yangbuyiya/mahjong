import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: '/admin/',
  plugins: [vue({ template: { transformAssetUrls: false } })],
  build: {
    rollupOptions: {
      output: { manualChunks: id => id.includes('/node_modules/zrender/') ? 'renderer' : undefined },
    },
  },
  server: {
    host: '127.0.0.1',
    proxy: {
      '/art/': 'http://127.0.0.1:3000',
      '/api/admin/': 'http://127.0.0.1:3000',
    },
  },
})

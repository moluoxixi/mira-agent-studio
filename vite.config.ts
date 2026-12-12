import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  // Only the server loads .env. Frontend builds also run during isolated acceptance.
  envDir: false,
  server: {
    fs: {
      deny: [
        '.env',
        '.env.*',
        '**/.data/**',
        '**/.runtime/**',
        '**/deploy/**',
        '**/docs/**',
        '**/reports/**',
        '**/.npmrc',
        '**/.yarnrc.yml',
        '**/.git/**',
        '**/work/**',
        '**/*.sqlite*',
        '**/*.key',
        '**/backups/**',
        '**/*.gguf',
        '**/server/**',
        '**/tests/**',
        '**/scripts/**',
        '*.{crt,pem,p12,pfx,cer,der}',
      ],
    },
  },
})

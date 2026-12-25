import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  // Only the server loads .env. Frontend builds also run during isolated acceptance.
  envDir: false,
  build: {
    rolldownOptions: {
      output: {
        // Keep route code lazy without a separate HTTP request for every shared icon.
        codeSplitting: {
          groups: [
            {
              name: 'ui-vendor',
              test: /[\\/]node_modules[\\/](?:@vue|vue|@lucide[\\/]vue)[\\/]/,
              minShareCount: 2,
            },
          ],
        },
      },
    },
  },
  server: {
    fs: {
      allow: ['.', '../../packages/contracts', '../../packages/domain', '../../node_modules'],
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
        '**/apps/api/**',
        '**/apps/executor/**',
        '**/packages/runner/**',
        '**/*.test.ts',
        '**/tests/**',
        '**/scripts/**',
        '*.{crt,pem,p12,pfx,cer,der}',
      ],
    },
  },
})

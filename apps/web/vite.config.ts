import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  // Only the server loads .env. Frontend builds also run during isolated acceptance.
  envDir: false,
  build: {
    manifest: true,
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
            {
              name: 'markdown-parser',
              test: /[\\/]node_modules[\\/]stream-markdown-parser[\\/]/,
            },
          ],
        },
      },
    },
  },
  server: {
    fs: {
      allow: ['.', '../../packages/contracts', '../../packages/skills', '../../node_modules'],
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
        '**/apps/executor/**',
        '**/packages/server/**',
        '**/*.test.ts',
        '**/tests/**',
        '**/tools/**',
        '**/spec/**',
        '*.{crt,pem,p12,pfx,cer,der}',
      ],
    },
  },
})

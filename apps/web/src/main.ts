import { createApp } from 'vue'
import App from './App.vue'
import Button from './components/BaseButton/index.vue'
import type { PlatformRoute, Route } from './router/routes'
import { listenForNavigation } from './router/navigation'
import { init, watchWorkspace } from './composables/useWorkspace'
import './styles/style.css'
import './styles/layout.css'
import './styles/web.css'
import './styles/platform.css'

const modules = import.meta.glob<{ default: Route[]; platform?: PlatformRoute[] }>('./modules/*/*/route.ts', {
  eager: true,
})
const routes = Object.values(modules).flatMap((module) => module.default)
const platform = Object.values(modules).flatMap((module) => module.platform ?? [])
const app = createApp(App, { routes, platform })
app.onUnmount(listenForNavigation(init))
app.onUnmount(watchWorkspace())
app.component('Btn', Button)
app.mount('#app')

declare module 'vue' {
  export interface GlobalComponents {
    Btn: typeof Button
  }
}

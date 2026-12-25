import { createApp } from 'vue'
import App from './App.vue'
import Button from './components/BaseButton/index.vue'
import type { Route } from './router/routes'
import { listenForNavigation } from './router/navigation'
import { init, watchWorkspace } from './composables/useWorkspace'
import './styles/style.css'
import './styles/layout.css'
import './styles/web.css'

const modules = import.meta.glob<Route[]>('./modules/*/*/route.ts', { eager: true, import: 'default' })
const routes = Object.values(modules).flat()
const app = createApp(App, { routes })
app.onUnmount(listenForNavigation(init))
app.onUnmount(watchWorkspace())
app.component('Btn', Button)
app.mount('#app')

declare module 'vue' {
  export interface GlobalComponents {
    Btn: typeof Button
  }
}

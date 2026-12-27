import { createApp } from 'vue'
import App from './App.vue'
import Button from './components/BaseButton/index.vue'
import type { PlatformRoute } from './router/routes'
import { listenForNavigation } from './router/navigation'
import './styles/style.css'
import './styles/platform.css'

const modules = import.meta.glob<PlatformRoute[]>('./modules/*/*/route.ts', {
  eager: true,
  import: 'platform',
})
const app = createApp(App, { routes: Object.values(modules).flat() })
app.onUnmount(listenForNavigation())
app.component('Btn', Button)
app.mount('#app')

declare module 'vue' {
  export interface GlobalComponents {
    Btn: typeof Button
  }
}

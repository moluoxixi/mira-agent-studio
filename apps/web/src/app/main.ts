import { createApp } from 'vue'
import App from './App.vue'
import Button from '../shared/ui/Button.vue'
import './style.css'
import './layout.css'
import './web.css'
const app = createApp(App)
app.component('Btn', Button)
app.mount('#app')

declare module 'vue' {
  export interface GlobalComponents {
    Btn: typeof Button
  }
}

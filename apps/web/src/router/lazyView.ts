import { defineAsyncComponent, type AsyncComponentLoader, type Component } from 'vue'
import ViewState from '../components/ViewState/index.vue'

// Keep an unsaved draft intact when a page chunk cannot load.
export function lazyView<T extends Component>(loader: AsyncComponentLoader<T>) {
  return defineAsyncComponent({
    loader,
    loadingComponent: ViewState,
    errorComponent: ViewState,
    delay: 300,
    timeout: 20000,
  })
}

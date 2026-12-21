import { defineAsyncComponent, type AsyncComponentLoader, type Component } from 'vue'
import ViewState from './ViewState.vue'
import DialogState from './DialogState.vue'

// A stale bundle after a release, or a slow connection, must still leave the
// user a way to navigate or dismiss a dialog. Never auto-reload a dirty draft.
export function lazyView<T extends Component>(
  loader: AsyncComponentLoader<T>,
  kind: 'page' | 'dialog' = 'page',
) {
  const placeholder = kind === 'dialog' ? DialogState : ViewState
  return defineAsyncComponent({
    loader,
    loadingComponent: placeholder,
    errorComponent: placeholder,
    delay: 300,
    timeout: 20000,
  })
}

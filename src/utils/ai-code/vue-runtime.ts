// Use the self-contained browser runtime: hosts may externalize the bare `vue`
// package to window.Vue, which a React host does not provide. Both the mount
// bridge and virtual modules must use this exact instance for reactivity.
import * as runtime from 'vue/dist/vue.runtime.esm-browser.prod.js'

export const vueRuntime: typeof import('vue') = runtime

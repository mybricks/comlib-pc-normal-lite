import { requireScriptFromUrl } from './helper'

let loading: Promise<unknown> | undefined

export function loadBabel(): Promise<unknown> {
  if (window.Babel) return Promise.resolve()
  if (!loading) {
    loading = requireScriptFromUrl('https://f2.beckwai.com/udata/pkg/eshop/fangzhou/asset/babel/standalone/7.24.7/babel.min.js')
      .catch(error => { loading = undefined; throw error })
  }
  return loading
}

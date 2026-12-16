import React from 'react'
import context from '../context'
import { createUnderstandAnyUI as createUI } from '../understand-any'

const subscribeFileChanges = (refresh: () => void) =>
  context.component?.events?.on('fileChange', refresh) ?? (() => {})

/** Supply the host's file-change subscription through props. */
export function createUnderstandAnyUI(...args: Parameters<typeof createUI>) {
  const UI = createUI(...args)
  const UnderstandAny = (props: React.ComponentProps<typeof UI>) =>
    React.createElement(UI, { subscribeFileChanges, ...props })
  return Object.assign(UnderstandAny, { getInfo: UI.getInfo })
}

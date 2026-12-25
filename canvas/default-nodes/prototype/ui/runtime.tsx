import React, { lazy, Suspense } from 'react'

const PrototypeEditor = lazy(() => import(/* webpackMode: "eager" */ './editor'))

export default function PrototypeRuntime(props: any) {
  return (
    <Suspense fallback={null}>
      <PrototypeEditor {...props} />
    </Suspense>
  )
}

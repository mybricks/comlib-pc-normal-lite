import React, { forwardRef } from 'react'
import { useWrapperComponent } from '../hooks'
import ErrorBoundary from './ErrorBoundary'
import Render, { RenderRef, RenderProps } from './render'
import type { Wrapper } from '../types'

interface NextRuntimeProps extends RenderProps {
  wrapper?: Wrapper
  onBoundaryError?: (error: Error) => void
}

interface NextRuntimeRef extends RenderRef {}

const NextRuntime = ((props) => {
	const WrapperComponent = useWrapperComponent(props.wrapper)

	return (
		<WrapperComponent>
			<ErrorBoundary
				ErrorView={props.ErrorView}
				onError={props.onBoundaryError ?? (() => {})}
			>
				<Render
					// ref={ref}
					{...props}
					// @ts-ignore 引擎特殊处理逻辑
					// _onError_={(error) => {
					// 	props.onRuntimeError(error, error)
					// }}
				/>
			</ErrorBoundary>
		</WrapperComponent>
	)
})

export type { NextRuntimeProps, NextRuntimeRef }

export default NextRuntime

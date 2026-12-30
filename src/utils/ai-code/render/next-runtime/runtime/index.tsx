import React, { createContext, useContext } from 'react'
import { useWrapperComponent } from '../hooks'
import ErrorBoundary from './ErrorBoundary'
import Render, { RenderRef, RenderProps } from './render'
import type { Wrapper } from '../types'

interface NextRuntimeProps extends RenderProps {
  wrapper?: Wrapper
  onBoundaryError?: (error: Error) => void
}

interface NextRuntimeRef extends RenderRef {}

const RuntimeErrorContext = createContext<Pick<RenderProps, 'vibing' | 'LoadingView' | 'ErrorView'>>(null!)

// 文件系统会长期持有 ErrorView，通过 Context 读取当前生成状态。
const RuntimeErrorView: RenderProps['ErrorView'] = ({ error }) => {
	const { vibing, LoadingView, ErrorView } = useContext(RuntimeErrorContext)
	if (vibing) {
		return <LoadingView tip='检测到运行错误，正在修复...' withContainer={false}/>
	}
	return <ErrorView error={error}/>
}

const NextRuntime = ((props) => {
	const WrapperComponent = useWrapperComponent(props.wrapper)

	return (
		<RuntimeErrorContext.Provider value={{ vibing: props.vibing, LoadingView: props.LoadingView, ErrorView: props.ErrorView }}>
			<WrapperComponent>
				<ErrorBoundary
					ErrorView={RuntimeErrorView}
					onError={props.onBoundaryError ?? (() => {})}
				>
					<Render {...props} ErrorView={RuntimeErrorView}/>
				</ErrorBoundary>
			</WrapperComponent>
		</RuntimeErrorContext.Provider>
	)
})

export type { NextRuntimeProps, NextRuntimeRef }

export default NextRuntime

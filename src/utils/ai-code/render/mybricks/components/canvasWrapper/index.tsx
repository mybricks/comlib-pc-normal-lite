import React, { type PropsWithChildren } from 'react'
import css from './index.less'

const DebugIcon = () => {
  return <svg viewBox="0 0 1024 1024" p-id="2377" width="32" height="32"><path d="M264.3 141.6l275.4 179.3 284 184.8c1 0.6 3.6 2.4 3.6 6.7 0 4.3-2.6 6.1-3.6 6.7L539.8 704 264.3 883.3c-0.2-1-0.3-2.1-0.3-3.5V145.1c0-1.3 0.2-2.5 0.3-3.5M262 66.2c-36.5 0-70 32.9-70 78.9v734.6c0 46 33.5 78.9 70 78.9 11.6 0 23.6-3.3 34.8-10.7L579 764.2l284-184.8c48.5-31.6 48.5-102.5 0-134.1L579 260.5 296.9 76.9c-11.3-7.3-23.2-10.7-34.9-10.7z" fill="#515151" p-id="2378"></path></svg>
}

const StopIcon = () => {
  return <svg viewBox="0 0 1024 1024" width="32" height="32"><path d="M512 64a448.128 448.128 0 0 0 0 896 446.976 446.976 0 0 0 381.056-212.288c18.56-30.08 0-48.768-30.016-67.392-30.08-18.624-60.16-30.08-78.784 0A318.976 318.976 0 0 1 512 832a320 320 0 0 1 0-640c35.328 0 40.448-30.72 40.448-66.048S547.328 64 512 64z m447.68 469.568c6.784-177.92-84.672-327.616-220.224-407.616-30.464-17.92-47.104 1.92-65.088 32.384-17.92 30.4-30.464 59.904 0 77.824A319.744 319.744 0 0 1 832 512c0 35.328 33.664 40.576 61.056 52.864 27.328 12.288 65.28 3.968 66.624-31.296z" fill="#515151"></path></svg>
}

interface Props extends PropsWithChildren {
  className?: string
  showCanvasToolbar?: boolean
  title: string
  debugging?: boolean
  onDebug?: () => void
}

const CanvasWrapper = ({ children, className, showCanvasToolbar, title, debugging, onDebug }: Props) => {
  if (!showCanvasToolbar) return <>{children}</>

  return (
    <div className={className ? `${css.canvasWrapper} ${className}` : css.canvasWrapper} data-docs-type={debugging ? null : 'web-page'}>
      <div className={debugging ? css.debugToolbar : css.canvasToolbar} data-zone-ignore={1}>
        {onDebug ? (
          debugging ? (
            <div className={css.debugContainer}>
              <div
                className={css.debugStop}
                onClick={onDebug}
              >
                <span></span>
                <span>
                  <StopIcon />
                </span>
              </div>
              <label>调试中</label>
            </div>
          ) : (
            <>
              <button
                className={css.btnDebug}
                data-mybricks-tip={'调试当前页面'}
                onClick={onDebug}
              >
                <DebugIcon />
              </button>
              <label>{title}</label>
            </>
          )
        ) : (
          <label>{title}</label>
        )}
        
      </div>
      {children}
    </div>
  )
}

export default CanvasWrapper

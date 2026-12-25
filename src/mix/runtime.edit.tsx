import React, { useLayoutEffect, useState } from 'react';
import Runtime from './runtime';
import RuntimeEditView from './runtime.edit.view';
import context, { config } from './context';
import { registerSandbox } from './sandbox';
import RuntimeIframe from '../platforms/local-iframe/runtime'
import globalContext from './global-context';
import { createTranslateFree, type TranslateFree } from './editors/freeLayout/translateFree';

// 编辑态入口加载时注册，供先于组件库初始化的应用配置按调用时读取。
if (typeof window !== 'undefined') {
  const appWindow = window as Window & { _forApp_?: { _translateFree_?: TranslateFree } };
  const forApp = (appWindow._forApp_ ??= {});
  forApp._translateFree_ = createTranslateFree(context);
}

function Component(props) {
  if (config.getFrontendMode() === 'local-iframe') {
    return <RuntimeIframe {...props} />
  }

  const [render, setRender] = useState(false)
  const [sandboxError, setSandboxError] = useState<string | null>(null)

  useLayoutEffect(() => {
    // 注册沙箱：将 mix 组件的文件系统和上下文桥接给 plugin-ai 的 CodeAgent
    registerSandbox(props.id).then(() => {
      // console.log('[初始化成功]', {
      //   context,
      //   props
      // })
      setRender(true)
    }).catch((error) => {
      console.error('[初始化错误]', error)
      setSandboxError('工程加载失败，请刷新页面后重试')
    });
  }, [])

  if (sandboxError) {
    return (
      <div
        role="alert"
        style={{ padding: 16, color: '#ff4d4f' }}
      >
        {sandboxError}
      </div>
    )
  }

  return (
    <RuntimeEditView
      runtimeComponent={Runtime}
      runtimeProps={props}
      ready={render}
      context={context}
      config={config}
    />
  );
}

export default (props: any) => {

  const [ready, setReady] = useState(false)

  useLayoutEffect(() => {
    if (!(window as any).mybricks.Workbench) {
      // 兼容非多实例版本，仍使用comId(组件ID)
      globalContext.agentId = props.id
    }
    const cancel = context.events.on("componentReady", (ready) => {
      setReady(ready)
    })

    return () => {
      cancel()
    }
  }, [])

  return ready && <Component {...props}/>
};

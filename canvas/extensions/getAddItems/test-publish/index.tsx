import React, { useCallback } from 'react'

export default function ({ sdk }) {
  return {
    title: '发布',
    type: 'normal',
    comNS: 'canvas.normal',
    inputs: [
      {
        id: 'getFiles',
        title: '获取文件列表'
      }
    ],
    outputs: [],
    data: {},
    editors: () => {

    },
    runtime: () => {
      const onClick = useCallback(async () => {
        // 这里的 getFiles 对应 inputs 里配置的 getFiles
        const values = sdk.inputs['getFiles']()
        const files = values[0]
        console.log('files', files)
      }, [])
      return (
        <div
          onClick={onClick}
        >发布</div>
      )
    }
  }
}
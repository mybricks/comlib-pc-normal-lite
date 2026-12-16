import { useEffect, useState } from 'react'
import type { TasksStore } from './types'

export function useTasksContent(store: Pick<TasksStore, 'getContent' | 'subscribeContent'>): string | null {
  const [content, setContent] = useState(() => store.getContent())
  useEffect(() => {
    const unsubscribe = store.subscribeContent(setContent)
    setContent(store.getContent())
    return unsubscribe
  }, [store])
  return content
}

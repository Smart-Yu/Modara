import { useState, useEffect } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { api } from './bridge'
import ProjectOptions from '../projects/ProjectOptions'
import type { Project, Catalog } from '../catalog/types'
import type { Workflow } from '../catalog/workflows'

type Batch = { id: number; paths: string[] }
type Props = {
  ready: boolean
  idle: boolean
  projects: Project[]
  done: (catalog: Catalog) => void
  say: (message: string) => void
}
export default function LaunchPrompt({ ready, idle, projects, done, say }: Props) {
  const [request, setRequest] = useState<Batch | null>(null)
  const [busy, lock] = useState(false)
  const [key, refresh] = useState(0)
  useEffect(() => {
    if (!ready) return
    let active = true
    const next = () => {
      void invoke<Batch | null>('next_launch').then((item) => {
        if (active) setRequest(item)
      })
    }
    const listener = api.on('launch-ready', next)
    void listener.then(next)
    return () => {
      active = false
      void listener.then((off) => off())
    }
  }, [ready, key])
  async function finish(accept: boolean, projectId: number | null = null, workflow?: Workflow) {
    if (busy || !request) return
    lock(true)
    try {
      const catalog = await invoke<Catalog | null>('complete_launch', {
        id: request.id,
        accept,
        projectId,
        workflow,
      })
      if (catalog) done(catalog)
      setRequest(null)
      refresh((n) => n + 1)
    } catch (err) {
      say(String(err))
    } finally {
      lock(false)
    }
  }
  if (!request || !idle) return null
  return (
    <div
      className="launch-prompt"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.stopPropagation()
          void finish(false)
        }
      }}
    >
      <ProjectOptions
        key={request.id}
        options={{ type: 'drop' }}
        projects={projects}
        models={[]}
        paths={request.paths}
        busy={busy}
        close={() => void finish(false)}
        save={() => {}}
        disconnect={() => {}}
        connect={(_, pid, mode) => void finish(true, pid, mode)}
      />
    </div>
  )
}

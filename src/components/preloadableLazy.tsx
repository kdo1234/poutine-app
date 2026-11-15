import { Component, lazy, useState, type ComponentType, type ReactNode } from 'react'
import { lazyModule } from '../domain/lazyModule'

export type PreloadableComponent<P extends object> = ComponentType<P> & {
  /** Loads the chunk; later mounts render synchronously instead of suspending. */
  preload: () => Promise<unknown>
}

/**
 * `React.lazy` that stops suspending once its chunk has loaded (by preload or an earlier
 * mount). An instance keeps the variant it mounted with, so a panel that mounted while the
 * chunk was loading is never remounted (and never loses its state) when the load finishes.
 * `name` becomes the component's name/displayName (DevTools, panel registry tests).
 * A rejection clears the `lazyModule` memo. React also caches that rejection on the `lazy`
 * object, so the boundary drops that object and Retry's remount builds a new one.
 */
export function preloadableLazy<P extends object>(name: string, load: () => Promise<ComponentType<P>>): PreloadableComponent<P> {
  let loaded: ComponentType<P> | null = null
  let attempt: ComponentType<P> | null = null
  const loadOnce = lazyModule(async () => {
    const component = await load()
    loaded = component
    return component
  })
  const preload = () => loadOnce()

  function Attempt(props: P) {
    attempt ??= lazy(async () => ({ default: await loadOnce() }))
    const Lazy = attempt
    return <Lazy {...props} />
  }

  class ChunkBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
    state: { error: unknown } = { error: null }

    static getDerivedStateFromError(error: unknown): { error: unknown } {
      return { error }
    }

    componentDidCatch(error: unknown): void {
      // The rejected React.lazy stays through the replay that reached this boundary.
      // Drop it before the parent notice's Retry mounts the chunk again.
      attempt = null
      throw error instanceof Error ? error : new Error('Chunk failed to load')
    }

    render() {
      if (this.state.error) return null
      return this.props.children
    }
  }

  function PreloadableLazyComponent(props: P) {
    const [Direct] = useState(() => loaded)
    if (Direct) return <Direct {...props} />
    return <ChunkBoundary><Attempt {...props} /></ChunkBoundary>
  }
  Object.defineProperty(PreloadableLazyComponent, 'name', { value: name })
  return Object.assign(PreloadableLazyComponent, { displayName: name, preload })
}

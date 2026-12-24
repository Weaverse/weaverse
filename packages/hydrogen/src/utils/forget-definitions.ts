import { Weaverse } from '@weaverse/react'

interface ComponentModule {
  schema?: { type?: string }
}

export function forgetDefinitions(components: (ComponentModule | undefined)[]) {
  for (let component of components) {
    Weaverse.elementRegistry.delete(component?.schema?.type)
  }
}

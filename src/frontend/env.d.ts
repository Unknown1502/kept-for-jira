/// <reference types="vite/client" />

/** The slice of `react-dom/client` the app uses (the project does not depend on `@types/react-dom`). */
declare module 'react-dom/client' {
  import type { ReactNode } from 'react';

  export interface Root {
    render(children: ReactNode): void;
    unmount(): void;
  }
  export function createRoot(container: Element | DocumentFragment): Root;
}

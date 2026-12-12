// Just the piece of node:async_hooks the Worker uses (Workers' nodejs_compat provides it natively).
// Kept tiny on purpose instead of pulling in all of @types/node next to the Workers types.
declare module "node:async_hooks" {
  export class AsyncLocalStorage<T> {
    getStore(): T | undefined;
    run<R>(store: T, fn: () => R): R;
  }
}

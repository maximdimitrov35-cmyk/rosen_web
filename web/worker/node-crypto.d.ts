// Just the piece of node:crypto the Worker uses (Workers' nodejs_compat provides it natively).
// Kept tiny on purpose instead of pulling in all of @types/node next to the Workers types.
declare module "node:crypto" {
  export function scryptSync(
    password: string | Uint8Array,
    salt: string | Uint8Array,
    keylen: number,
    options?: { N?: number; r?: number; p?: number; maxmem?: number },
  ): { toString(encoding: "hex"): string };
}

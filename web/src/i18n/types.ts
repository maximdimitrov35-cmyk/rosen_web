/** Plural forms keyed by Intl.PluralRules categories. `other` is always required. */
export type Plural = { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string };

/** English plural helper: lets English files declare a plural with just one/other
 *  while keeping the shared `Plural` type, so ru/bg/fr can add few/many. */
export const p = (forms: Plural): Plural => forms;

/** Turns an English namespace's type into the shape other languages must match:
 *  same keys, strings stay strings, plurals stay Plural. */
export type Shape<T> = { [K in keyof T]: T[K] extends Plural ? Plural : string };

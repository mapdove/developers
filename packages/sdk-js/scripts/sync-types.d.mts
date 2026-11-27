/** Writes nothing: returns the text src/types.gen.ts should have. */
export function generate(): string;
/** True when packages/shared is next to this package (MapDove's main repository). */
export function hasSharedSource(): boolean;
/** The file without the platform-admin declarations. */
export function withoutAdmin(text: string): string;

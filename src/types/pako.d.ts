declare module "pako" {
  export function inflateRaw(input: Uint8Array): Uint8Array;
  const pako: { inflateRaw(input: Uint8Array): Uint8Array };
  export default pako;
}

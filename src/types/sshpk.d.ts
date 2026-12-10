declare module 'sshpk' {
  export function identityForHost(host: string): unknown;
  export function parsePrivateKey(key: string | Buffer, format: 'pem'): unknown;
  export function createSelfSignedCertificate(subject: unknown, key: unknown,
    options: { serial: Buffer; purposes: string[] }): { toBuffer(format: 'pem'): Buffer };
}

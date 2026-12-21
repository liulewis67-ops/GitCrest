import type { KeyObject } from "node:crypto";

export function canonicalizeLinuxUpdateInfo(updateInfo: unknown): string | undefined;
export function signLinuxUpdateInfo<T extends Record<string, unknown>>(
  updateInfo: T,
  privateKeyInput: string | Buffer | KeyObject,
): T & { gitcrestSignatureVersion: 1; gitcrestSignature: string };
export function verifyLinuxUpdateInfoSignature(updateInfo: unknown, publicKeyBase64: string): boolean;
export function exportLinuxUpdatePublicKey(privateKeyInput: string | Buffer | KeyObject): string;

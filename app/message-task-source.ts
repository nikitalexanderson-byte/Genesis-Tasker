import type { SharedMember } from "./cloud-sync";

export type MessageTaskSource = {
  text: string;
  href: string;
  readers: () => Promise<readonly string[]>;
};

export function messageTaskTitle(text: string): string {
  return Array.from(text.trim().split(/\r?\n/, 1)[0].trim()).slice(0, 160).join("");
}

export function extraMessageTaskReaders(source: readonly string[], destination: readonly SharedMember[]) {
  const known = new Set(source);
  return destination.filter(member => !known.has(member.userId)).sort((left, right) => left.userId.localeCompare(right.userId));
}

import { twMerge } from "tailwind-merge";

export type ClassValue =
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined
  | readonly ClassValue[]
  | { readonly [key: string]: unknown };

function collect(value: ClassValue, out: string[]): void {
  if (!value) return;
  if (typeof value === "string") {
    out.push(value);
  } else if (typeof value === "number" || typeof value === "bigint") {
    out.push(String(value));
  } else if (Array.isArray(value)) {
    for (const item of value as readonly ClassValue[]) collect(item, out);
  } else if (typeof value === "object") {
    for (const [key, enabled] of Object.entries(value)) {
      if (enabled) out.push(key);
    }
  }
}

/** Joins class values (strings, arrays, conditional objects), skipping falsy ones. */
export function classNames(...inputs: ClassValue[]): string {
  const out: string[] = [];
  for (const input of inputs) collect(input, out);
  return out.join(" ");
}

export function cn(...inputs: ClassValue[]): string {
  return twMerge(classNames(...inputs));
}

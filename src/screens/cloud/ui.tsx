import type { ReactNode } from "react";
import { Panel } from "@/components/Panel";

export const input =
  "block w-full min-w-0 mt-1 border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-sm text-zinc-100 focus:border-zinc-400";
export const button =
  "border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm text-zinc-200 hover:bg-zinc-800 disabled:opacity-50";
export const primary =
  "bg-zinc-100 px-3 py-1.5 text-sm font-medium text-zinc-950 hover:bg-white disabled:opacity-50";
export const stack = "space-y-4 text-sm text-zinc-300";
export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto max-w-md px-5 pt-[12vh]">
      <img src="/brand/cruxible-wordmark-white.svg" alt="Cruxible" className="mb-5 h-6" />
      <Panel title={title}>
        <div className={stack}>{children}</div>
      </Panel>
    </main>
  );
}
export function Alert({ children }: { children: ReactNode }) {
  return (
    <p className="text-sm text-red-300" role="alert">
      {children}
    </p>
  );
}

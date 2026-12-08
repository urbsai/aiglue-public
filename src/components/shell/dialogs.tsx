"use client";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

/** A modal dialog. Escape and the close button call `close`; focus returns to where it was. */
export function Modal({ title, close, children, className = "" }: { title: string; close: () => void; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.showModal();
    // showModal focuses the first control (the close button); React's autoFocus ran while the dialog was hidden.
    ref.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => previous?.focus();
  }, []);
  return <dialog ref={ref} className={"hub-dialog " + className} aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); close(); }}>
    <header><h2 id={titleId}>{title}</h2><button type="button" aria-label="Close dialog" onClick={close}><X size={14} /></button></header>
    {children}
  </dialog>;
}

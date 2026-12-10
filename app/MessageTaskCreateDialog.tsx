"use client";

import { useEffect, useId, useRef } from "react";
import type { CalendarMode } from "./calendar-data";
import { DialogCloseButton } from "./DialogCloseButton";
import { translateText, type Language } from "./i18n";
import type { MessageTaskSource } from "./message-task-source";
import { SharedTaskCreate } from "./SharedTaskCreate";
import type { TimeFormat } from "./time-format";
import "./shared-projects-layout.css";
import "./shared-dialog-ui.css";

export function MessageTaskCreateDialog({ source, language, enabledCalendars, timeFormat, initialSpaceId, initialProjectId, onClose, onCreated }: {
  source: MessageTaskSource; language: string; enabledCalendars: CalendarMode[]; timeFormat: TimeFormat;
  initialSpaceId?: string; initialProjectId?: string; onClose: () => void; onCreated: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const t = (text: string) => translateText(text, language as Language);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="shared-projects-modal message-task-create-modal" aria-labelledby={heading} onClose={onClose}>
    <header><h2 id={heading}>{t("Создать задачу")}</h2>
      <DialogCloseButton type="button" aria-label={t("Закрыть")} onClick={() => ref.current?.close()} />
    </header>
    <SharedTaskCreate language={language} enabledCalendars={enabledCalendars} timeFormat={timeFormat}
      initialSpaceId={initialSpaceId} initialProjectId={initialProjectId} messageSource={source} onCreated={onCreated} />
  </dialog>;
}

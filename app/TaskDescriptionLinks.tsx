"use client";

import { Fragment, useEffect, useState } from "react";
import { ExperimentalIcon } from "./ExperimentalIcon";
import { translateText, type Language } from "./i18n";
import { isGenesisLink, isTaskMessageLink, taskDescriptionLinks, type TaskDescriptionLink, type TaskLinkMetadata } from "./task-description-links";
import { requestTaskLinkMetadata, taskLinkPreviewSession } from "./cloud-sync";
import "./task-description-links.css";

type Props = { description: string; language?: string };

export function TaskDescriptionText({ description, className }: { description: string; className?: string }) {
  if (!description) return null;
  const links = taskDescriptionLinks(description);
  return <p className={className} data-no-translate>{links.map((link, index) => (
    <Fragment key={link.start}>{description.slice(links[index - 1]?.end ?? 0, link.start)}
      <a className="task-description-url" href={link.href} target="_blank" rel="noopener noreferrer" title={link.text}>
        {isTaskMessageLink(link.href) ? <span data-no-translate="false">{translateText("К сообщению")}</span> : link.text}
      </a>
    </Fragment>
  ))}{description.slice(links.at(-1)?.end ?? 0)}</p>;
}

export function TaskLinkPreviews({ description, language }: Props) {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const t = (label: string) => translateText(label, language as Language | undefined);
  const links = [...new Map(taskDescriptionLinks(description).map(link => [link.href, link])).values()]
    .filter(link => !hidden.has(link.href)).slice(0, 3);
  if (!links.length) return null;
  const session = taskLinkPreviewSession();
  return <ul className="task-link-previews" aria-label={t("Ссылки")}>
    {links.map(link => <TaskLinkCard key={`${session?.owner ?? ""}:${session?.protectedAccount ?? false}:${link.href}`}
      link={link} owner={session?.owner} protectedAccount={session?.protectedAccount ?? false} t={t}
      onHide={() => setHidden(current => new Set([...current, link.href]))} />)}
  </ul>;
}

function TaskLinkCard({ link, owner, protectedAccount, t, onHide }: {
  link: TaskDescriptionLink; owner?: string; protectedAccount: boolean; t: (text: string) => string; onHide: () => void;
}) {
  const [approved, setApproved] = useState(false);
  const [metadata, setMetadata] = useState<TaskLinkMetadata | null>();
  const consentRequired = protectedAccount && !isGenesisLink(link.href);
  useEffect(() => {
    if (!owner || (consentRequired && !approved)) return;
    const controller = new AbortController();
    const load = () => void requestTaskLinkMetadata(link.href, owner, approved, controller.signal)
      .then(value => { if (!controller.signal.aborted) setMetadata(value); })
      .catch(() => { if (!controller.signal.aborted) setMetadata(null); });
    const timer = window.setTimeout(load, approved ? 0 : 600);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [owner, consentRequired, approved, link.href]);
  const hide = t("Скрыть");
  const image = metadata?.image && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(metadata.image) ? metadata.image : null;
  return <li>
    <div className="task-link-card">
      <a href={link.href} target="_blank" rel="noopener noreferrer" title={link.text}>
        {image ? <img src={image} width={64} height={64} alt="" /> : <ExperimentalIcon name="external-link" />}
        <span className="task-link-copy" data-no-translate>
          {metadata?.title && <strong>{metadata.title}</strong>}
          {metadata?.description && <small>{metadata.description}</small>}
          <span>{link.domain}</span>
        </span>
      </a>
      {owner && consentRequired && !approved && <div className="task-link-consent">
        <small>{t("GENESIS запросит страницу по ссылке, включая путь и параметры. Сайт, а также адресаты перенаправлений и запросов изображений увидят свои запросы. Фрагмент после # останется на устройстве.")}</small>
        <button type="button" className="secondary-button" onClick={() => setApproved(true)}>{t("Загрузить предпросмотр")}</button>
      </div>}
      {approved && metadata === null && <small role="status">{t("Предпросмотр недоступен")}</small>}
    </div>
    <button className="task-link-hide" type="button" aria-label={hide} title={hide} onClick={onHide}>
      <ExperimentalIcon name="close" />
    </button>
  </li>;
}

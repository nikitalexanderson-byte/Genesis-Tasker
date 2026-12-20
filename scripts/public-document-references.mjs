import assert from "node:assert/strict";

export function assertPublicDocumentReferences(html, slug) {
  assert.doesNotMatch(html, /genesiscalendar\.ru|beget|yandex|яндекс/i,
    `${slug}: retired hosting and provider references must be absent`);
}

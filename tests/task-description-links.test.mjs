import assert from "node:assert/strict";
import test from "node:test";
import { isGenesisLink, taskDescriptionLinks, taskLinkPreviewPayload } from "../app/task-description-links.ts";

test("preview requests omit the fragment while navigation keeps the complete link", () => {
  const resource = "https://example.org/a%23b?q=%23part";
  for (const fragment of ["", "#", "#section#more"]) {
    const [link] = taskDescriptionLinks(resource + fragment);
    for (const privateAccount of [true, false]) {
      assert.deepEqual(taskLinkPreviewPayload(link.href, privateAccount), {
        url: resource, mode: privateAccount ? "private-v1" : "public"
      });
    }
    assert.equal(link.href, resource + fragment);
  }
});

test("links preserve source ranges and balanced punctuation in older descriptions", () => {
  const source = "Смотри (https://example.com/document_(v2)). Затем https://EXAMPLE.org/новость; конец";
  const links = taskDescriptionLinks(source);
  assert.deepEqual(links.map(link => link.text), ["https://example.com/document_(v2)", "https://EXAMPLE.org/новость"]);
  assert.deepEqual(links.map(link => link.domain), ["example.com", "example.org"]);
  for (const link of links) assert.equal(source.slice(link.start, link.end), link.text);
});

test("invalid input remains ordinary text", () => {
  const source = "https:// http://alice:password@example.org/ javascript:alert(1) https://example.org\\path https://example.org/" + "x".repeat(2048);
  assert.deepEqual(taskDescriptionLinks(source), []);
});

test("internal link classification checks the host", () => {
  assert.equal(isGenesisLink("https://genesiscalendar.com/?affairs=shared"), true);
  assert.equal(isGenesisLink("https://www.genesiscalendar.ru/"), true);
  assert.equal(isGenesisLink("https://notgenesiscalendar.com/"), false);
});

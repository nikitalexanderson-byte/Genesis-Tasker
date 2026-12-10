import assert from "node:assert/strict";
import test from "node:test";
import { extraMessageTaskReaders, messageTaskTitle } from "../app/message-task-source.ts";
import { messengerLocationFromUrl, messengerLocationUrl } from "../app/messenger-location.ts";
import { isTaskMessageLink } from "../app/task-description-links.ts";

test("a message prefills the first line without splitting Unicode characters", () => {
  assert.equal(messageTaskTitle("\n  Draft the launch notes\r\nMore context"), "Draft the launch notes");
  assert.equal(messageTaskTitle("🌘".repeat(200)), "🌘".repeat(160));
});

test("the audience review lists only new readers in a stable order", () => {
  const members = [{userId:"c",displayName:"C"},{userId:"a",displayName:"A"},{userId:"b",displayName:"B"}];
  assert.deepEqual(extraMessageTaskReaders(["a"], members).map(member => member.displayName), ["B", "C"]);
  assert.deepEqual(extraMessageTaskReaders(["a", "b", "c"], members), []);
});

test("native and web messenger deep links retain the exact conversation and sequence", () => {
  const chat = "d539f315-e4cb-473e-8dab-9c497a1f2994";
  const message = "6a879051-53ec-4daf-b737-41f78ac57b63";
  const href = messengerLocationUrl("https://genesiscalendar.com", chat, message, 600);
  assert.deepEqual(messengerLocationFromUrl(new URL(href)), {chat,message,sequence:600});
  assert.equal(isTaskMessageLink(href), true);
  assert.equal(isTaskMessageLink(href.replace("genesiscalendar.com","example.com")), false);
  assert.equal(messengerLocationFromUrl(new URL(href.replace("600","-1"))), null);
});

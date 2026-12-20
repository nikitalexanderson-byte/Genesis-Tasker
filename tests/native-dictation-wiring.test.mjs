import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = name => readFile(new URL(`../android/app/src/main/java/ru/genesis/calendar/ui/${name}.kt`, import.meta.url), 'utf8');

// Source contracts only. Production Kotlin and fake-recognizer device tests need a separately authorized native build.
test('native recognition requests fast system formatting and separates live hypotheses from provider finals', async () => {
  const speech = await source('VoiceSpeechInput');
  assert.match(speech, /Build\.VERSION\.SDK_INT >= 33[\s\S]*?EXTRA_ENABLE_FORMATTING, RecognizerIntent\.FORMATTING_OPTIMIZE_LATENCY/);
  assert.match(speech, /EXTRA_PARTIAL_RESULTS, true/);
  assert.match(speech, /recognizer\.listener\(listenerFor\(currentGeneration\)\)/);
  assert.match(speech, /if \(recognized\.isNotBlank\(\)\) finalTranscript\?\.invoke\(recognized\)/);
  const partialCommit = speech.split('fun commitPartial() {')[1].split('fun fail(')[0];
  assert.doesNotMatch(partialCommit, /finalTranscript/);
  assert.match(speech, /if \(!utteranceOpen\) finish\(\)/);
  assert.doesNotMatch(speech, /5_000/);
});

test('native dream dictation keeps live transcripts without an external spelling service', async () => {
  const editor = await source('DreamJournal');
  assert.match(editor, /onPartialTranscript =/);
  assert.match(editor, /readOnly=recording/);
  assert.doesNotMatch(editor, /spelling|speller|checkFinalPhrase/i);
});

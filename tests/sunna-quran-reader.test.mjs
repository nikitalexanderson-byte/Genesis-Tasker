import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { quranReference, quranSearchKey } from "../app/sunna-quran-reader.ts";

const catalog = JSON.parse(readFileSync(new URL("../app/sunna-quran-index.json", import.meta.url), "utf8"));
const daily = JSON.parse(readFileSync(new URL("../app/sunna-quran.json", import.meta.url), "utf8"));

test("the seven attributed editions have all 6,236 verses and immutable content identifiers", () => {
  assert.deepEqual(Object.keys(catalog.editions).sort(), ["ar", "de", "en", "es", "fr", "ru", "tr"]);
  const counts = catalog.chapters.map(({ count }) => count);
  assert.equal(counts.length, 114);
  assert.equal(counts.reduce((sum, count) => sum + count, 0), 6236);
  for (const [language, meta] of Object.entries(catalog.editions)) {
    const bytes = readFileSync(new URL(`../public/sunna-quran/v1/${meta.file}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), meta.sha256);
    const edition = JSON.parse(bytes);
    assert.equal(edition.language, language);
    assert.equal(edition.version, meta.version);
    assert.equal(edition.url, meta.url);
    assert.ok(edition.notice && edition.label);
    assert.deepEqual(edition.chapters.map(chapter => chapter.length), counts);
    for (const verse of edition.chapters.flat()) {
      assert.equal(typeof verse[0], "string");
      assert.ok(verse[0].trim());
    }
    if (language === "ar") {
      assert.equal(edition.notice, daily.copyright);
      for (const passage of daily.passages) for (const verse of passage.verses) {
        assert.equal(edition.chapters[passage.chapter - 1][verse.number - 1][0], verse.arabic);
      }
    }
  }
});

test("the 30 juz ranges cover every verse once and validate localized verse references", () => {
  assert.equal(catalog.juzs.length, 30);
  const references = catalog.chapters.flatMap(({ id, count }) =>
    Array.from({ length: count }, (_, index) => `${id}:${index + 1}`));
  let end = -1;
  for (const juz of catalog.juzs) {
    assert.equal(references.indexOf(juz.start), end + 1);
    const next = references.indexOf(juz.end);
    assert.ok(next > end);
    end = next;
  }
  assert.equal(end, 6235);
  assert.deepEqual(quranReference("٢:۲۵۵"), { chapter: 2, verse: 255, id: "2:255" });
  assert.equal(quranReference("114:7"), null);
  assert.equal(quranReference("0:1"), null);
  assert.equal(quranSearchKey("ٱلْفَاتِحَة"), "الفاتحة");
});

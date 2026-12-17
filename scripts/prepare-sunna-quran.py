"""Build verbatim, versioned Sunna reader editions from the documented source files."""
import csv
import hashlib
import json
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SOURCES = Path(sys.argv[1])
PUBLIC = ROOT / "public" / "sunna-quran" / "v1"
PUBLIC.mkdir(parents=True, exist_ok=True)


def source_json(name):
    return json.loads((SOURCES / name).read_text(encoding="utf-8-sig"))


def digest_file(name):
    return hashlib.sha256((SOURCES / name).read_bytes()).hexdigest()


sources = source_json("editions.json")
chapters = source_json("titles.source")["chapters"]
juz_by_number = {}
for juz in source_json("juz.source")["juzs"]:
    number = juz["juz_number"]
    boundaries = (juz["first_verse_id"], juz["last_verse_id"])
    assert juz_by_number.setdefault(number, boundaries) == boundaries
juzs = sorted(juz_by_number.items())
assert [row["id"] for row in chapters] == list(range(1, 115))
assert list(sorted(juz_by_number)) == list(range(1, 31))
references = [(row["id"], verse) for row in chapters for verse in range(1, row["verses_count"] + 1)]
assert len(references) == 6236
assert juzs[0][1][0] == 1 and juzs[-1][1][1] == len(references)
assert all(left[1][1] + 1 == right[1][0] for left, right in zip(juzs, juzs[1:]))

index = {
    "version": 1,
    "sources": sources["sources"],
    "chapters": [
        {
            "id": chapter["id"],
            "arabic": chapter["name_arabic"],
            "name": chapter["name_simple"],
            "ru": chapter["translated_name"]["name"],
            "count": chapter["verses_count"],
        }
        for chapter in chapters
    ],
    "juzs": [
        {
            "id": number,
            "start": ":".join(map(str, references[first - 1])),
            "end": ":".join(map(str, references[last - 1])),
        }
        for number, (first, last) in juzs
    ],
    "editions": {},
}


def write_edition(lang, label, version, url, notice, rows):
    assert [row[:2] for row in rows] == references, f"Verse sequence in {lang}"
    assert all(text.strip() for _, _, text, _ in rows), f"Empty verse in {lang}"
    grouped = [[] for _ in chapters]
    for sura, _, text, footnote in rows:
        grouped[sura - 1].append([text, footnote] if footnote else [text])
    data = {"language": lang, "label": label, "version": version, "url": url, "notice": notice, "chapters": grouped}
    encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    digest = hashlib.sha256(encoded).hexdigest()
    filename = f"{lang}-{digest}.json"
    (PUBLIC / filename).write_bytes(encoded)
    index["editions"][lang] = {
        "label": label, "version": version, "url": url, "file": filename,
        "sha256": digest, "sourceSha256": digest_file(f"{lang}.source"),
    }


lines = (SOURCES / "ar.source").read_text(encoding="utf-8-sig").splitlines()
arabic = [line.split("|", 2) for line in lines if line and not line.startswith("#")]
arabic_rows = [(int(sura), int(verse), text, "") for sura, verse, text in arabic]
tanzil_notice = "\n".join(line for line in lines if line.startswith("#"))
assert "Tanzil Project" in tanzil_notice and "CHANGING IT IS NOT ALLOWED" in tanzil_notice
write_edition("ar", "Tanzil Project · Uthmani", "1.1", "https://tanzil.net/", tanzil_notice, arabic_rows)

# The 1878 Sablukov translation is in the public domain. Preserve the digital edition's wording.
russian = source_json("ru.source")["data"]
assert russian["edition"]["identifier"] == "ru.sablukov"
russian_rows = [
    (sura["number"], verse["numberInSurah"], verse["text"], "")
    for sura in russian["surahs"] for verse in sura["ayahs"]
]
write_edition("ru", "Г. С. Саблуков", "1878", sources["sources"]["ru"],
              "Г. С. Саблуков. Коран. Перевод 1878 года. Цифровая редакция AlQuran Cloud (ru.sablukov).", russian_rows)

for lang, edition in sources["editions"].items():
    with (SOURCES / f"{lang}.source").open(encoding="utf-8-sig", newline="") as file:
        records = csv.reader(file)
        notice, *_ = next(records)
        assert edition["key"] in notice and edition["url"] in notice
        assert next(records) == ["id", "sura", "aya", "translation", "footnotes"]
        rows = []
        for serial, (row_id, sura, verse, text, footnote) in enumerate(records, 1):
            assert int(row_id) == serial
            rows.append((int(sura), int(verse), text, footnote))
    attribution = f'{edition["title"]}. {edition["desc"]} · QuranEnc.com'
    write_edition(lang, attribution, edition["version"], edition["url"], notice, rows)

(ROOT / "app" / "sunna-quran-index.json").write_text(
    json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
)

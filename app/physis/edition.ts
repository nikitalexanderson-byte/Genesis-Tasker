import editionCopy from "./edition-copy.json";

export type PhysisEdition = "orthodox" | "sunna";

export function physisEditionName(edition: PhysisEdition | undefined, language: string, fallback: string) {
  if (!edition) return fallback;
  if (edition === "sunna" && language === "ar") return "عافية";
  return editionCopy[language === "ru" ? "ru" : "en"].name[edition];
}

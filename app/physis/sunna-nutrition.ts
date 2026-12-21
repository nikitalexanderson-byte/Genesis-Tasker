import seed from "./nutrition-seed.json";
import editionCopy from "./edition-copy.json";
import { FOOD_REFERENCES } from "./food-reference-domain";
import type { DietTemplate, Food, Meal } from "./nutrition-domain";
import type { PhysisRecord, PhysisStore } from "./types";

// Whole plants, eggs, honey and ordinary finfish with known ingredients.
// Meat without verified sourcing, prepared foods and unreviewed additions are excluded.
const allowedIds = new Set([
  171688, 169705, 172421, 167755, 167762, 168191, 168421, 168422, 168437, 168462, 168998,
  169230, 169387, 169640, 169722, 170000, 170005, 170187, 170379, 170416, 170567, 171412,
  171705, 171711, 171998, 173424, 174665, 175120,
]);
const localizedBaseNames: Record<number, string> = {
  171688: "Яблоко с кожурой", 169705: "Овёс", 172421: "Чечевица варёная, без соли",
};
const names = new Map(seed.filter(food => allowedIds.has(food.fdcId)).map(food => {
  const reference = FOOD_REFERENCES.find(item => item.fdcId === food.fdcId);
  return [String(food.fdcId), new Set([
    food.description, reference?.name[1], localizedBaseNames[food.fdcId] ?? reference?.name[0],
  ])];
}));

export function sunnaFoodAllowed(food: Food, foodId: string): boolean {
  const id = food.provenance.id;
  return food.provenance.provider === "USDA" && foodId === "00000000-0000-4000-8000-" + id.padStart(12, "0")
    && !food.brand.trim() && food.compositionKnown && food.name === food.ingredients && names.get(id)?.has(food.name) === true;
}

function allowedMeal(meal: Meal): boolean {
  return meal.items.length > 0 && meal.items.every(item => sunnaFoodAllowed(item.food, item.foodId));
}

export function sunnaNutritionRecordAllowed(record: PhysisRecord): boolean {
  switch (record.kind) {
    case "food": return sunnaFoodAllowed(record.data as Food, record.id);
    case "recipe": return false;
    case "meal": return allowedMeal(record.data as Meal);
    case "diet-template": return (record.data as DietTemplate).meals.every(allowedMeal);
    default: return true;
  }
}

export function sunnaNutritionStore(store: PhysisStore, language: string): PhysisStore {
  const check = (records: PhysisRecord[]) => {
    if (!records.every(sunnaNutritionRecordAllowed)) throw new Error(editionCopy[language === "ru" ? "ru" : "en"].foodError);
  };
  return {
    ...store,
    records: store.records.filter(sunnaNutritionRecordAllowed),
    save: async record => { check([record]); await store.save(record); },
    saveMany: async records => { check(records); await store.saveMany(records); },
  };
}

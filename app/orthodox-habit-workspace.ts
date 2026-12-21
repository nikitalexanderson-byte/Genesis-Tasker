import type { HabitWorkspace } from "./habits";

export function orthodoxHabitWorkspace(workspace: HabitWorkspace) {
  const hidden = new Set(workspace.habits.filter(habit => habit.sacredPracticeId || habit.sacredSectorId || habit.stoicheionRestoration).map(habit => habit.id));
  if (!hidden.size) return workspace;
  return { ...workspace, habits: workspace.habits.filter(habit => !hidden.has(habit.id)),
    habitCompletions: workspace.habitCompletions.filter(entry => !hidden.has(entry.habitId)), dailyGoalRecords: [] };
}

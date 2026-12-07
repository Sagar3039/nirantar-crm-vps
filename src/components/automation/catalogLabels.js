/**
 * Workflow catalog words in the person's language, for screens that show triggers, actions, groups and recipes.
 * Labels and descriptions read from the catalogs (TRIGGER_BY_TYPE[type].label, STEP_BY_TYPE[type].desc,
 * CONDITION_OPERATORS[i].label, STEP_STATUS labels ...) are already translated when read (modelText.js); these helpers
 * cover the few words the catalogs keep as plain values: group headings and recipe names / categories.
 * Call them while rendering (inside a component that uses useTranslation("automation")) so a language switch redraws.
 */
import { modelText } from "./modelText.js";
import { TRIGGER_BY_TYPE, STEP_BY_TYPE } from "./workflowModel.js";

export { modelText };

/** "Send SMS" in the person's language; unknown types fall back to the type id made readable. */
export const triggerLabel = (type, fallback) => TRIGGER_BY_TYPE[type]?.label || fallback || readable(type);
export const actionLabel = (type, fallback) => STEP_BY_TYPE[type]?.label || fallback || readable(type);
/** Catalog group heading ("Contact", "Communication", "Flow control", condition field group "Opportunity"). */
export const groupLabel = (group) => modelText(group);
/** Recipe (workflow template) name and category (RECIPE_CATEGORIES). */
export const recipeName = (recipe) => modelText(recipe?.name);
export const recipeCategory = (category) => modelText(category);

const readable = (type) => (type ? String(type).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "");

// Deterministic planning: drafting a week from the rules, categorizing
// groceries, and building the prep plan. No model calls in this file.
// Grocery categories are ported from meal-planner/scripts/generate_plan.py.

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const NO_REPEAT_WEEKS = 3;

// Weeks are labeled by their Friday date, matching the original planner.
export function nextFriday(from = new Date()) {
  const date = new Date(from);
  const ahead = (5 - date.getDay() + 7) % 7 || 7; // Friday == 5
  date.setDate(date.getDate() + ahead);
  return date.toISOString().slice(0, 10);
}

export function recentIds(history, weeks = NO_REPEAT_WEEKS) {
  const sorted = [...(history.weeks || [])].sort((a, b) => b.week_of.localeCompare(a.week_of));
  const used = new Set();
  for (const week of sorted.slice(0, weeks)) {
    for (const id of week.used || []) used.add(id);
  }
  return used;
}

const SKIP_WORDS = ["eat out", "out to eat", "restaurant", "skip", "order in", "takeout", "take out", "no "];
const LEFTOVER_WORDS = ["leftover"];
const RULE_SYNONYMS = {
  "red meat": ["beef", "steak", "lamb", "pork", "taco", "bolognese", "burger", "meatball"],
  "fish": ["fish", "salmon", "tuna", "shrimp", "seafood", "sardine", "poke", "sushi"],
  "veggie": ["veggie", "vegetarian", "vegan", "tofu", "lentil", "chickpea", "bean", "cauliflower"],
  "vegetarian": ["veggie", "vegetarian", "vegan", "tofu", "lentil", "chickpea", "bean", "cauliflower"],
  "chicken": ["chicken"],
  "pasta": ["pasta", "spaghetti", "orzo", "noodle"],
  "soup": ["soup", "stew", "chili"],
  "pizza": ["pizza"],
};

export function ruleKind(rule) {
  const low = rule.toLowerCase();
  if (SKIP_WORDS.some((w) => low.includes(w))) return "out";
  if (LEFTOVER_WORDS.some((w) => low.includes(w))) return "leftovers";
  return "cook";
}

function recipeText(recipe) {
  return [recipe.name, (recipe.tags || []).join(" "), (recipe.ingredients || []).join(" ")]
    .join(" ").toLowerCase();
}

function scoreRecipe(recipe, rule) {
  const text = recipeText(recipe);
  const low = rule.toLowerCase();
  let score = 0;
  for (const [phrase, synonyms] of Object.entries(RULE_SYNONYMS)) {
    if (low.includes(phrase)) {
      for (const syn of synonyms) if (text.includes(syn)) score += 3;
    }
  }
  for (const word of low.split(/[^a-z]+/)) {
    if (word.length > 3 && text.includes(word)) score += 1;
  }
  return score;
}

function pickFor(rule, pool, avoid) {
  const scored = pool
    .map((r) => ({ r, score: rule ? scoreRecipe(r, rule) : 0 }))
    .filter((s) => !rule || s.score > 0);
  const candidates = rule ? scored : pool.map((r) => ({ r, score: 0 }));
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score || a.r.id.localeCompare(b.r.id));
  const fresh = candidates.filter((s) => !avoid.has(s.r.id));
  return (fresh[0] || candidates[0]).r;
}

// Draft order: fixed rules first, then leftover slots, then flexible slots.
export function draftPlan(rules, library, history) {
  const assignments = {};
  const avoid = recentIds(history);
  const takenThisWeek = new Set();

  const take = (rule) => {
    const pool = library.filter((r) => !takenThisWeek.has(r.id));
    const recipe = pickFor(rule, pool, avoid) || pickFor(rule, library, avoid);
    if (recipe) takenThisWeek.add(recipe.id);
    return recipe;
  };

  // 1. fixed rules, pinned to their days
  let fixedCooked = 0;
  for (const { day, rule } of rules.fixed_rules || []) {
    const kind = ruleKind(rule);
    if (kind === "out") {
      assignments[day] = "out";
    } else if (kind === "leftovers") {
      assignments[day] = "leftovers";
    } else {
      const recipe = take(rule);
      assignments[day] = recipe ? recipe.id : null;
      fixedCooked += 1;
    }
  }

  // 2. leftover slots on open days, spaced through the week
  let leftoversPlaced = Object.values(assignments).filter((v) => v === "leftovers").length;
  const leftoverOrder = ["Monday", "Thursday", "Wednesday", "Saturday", "Tuesday", "Friday", "Sunday"];
  for (const day of leftoverOrder) {
    if (leftoversPlaced >= (rules.leftover_slots || 0)) break;
    if (!(day in assignments)) {
      assignments[day] = "leftovers";
      leftoversPlaced += 1;
    }
  }

  // 3. flexible slots from the library, avoiding recent weeks
  let flexible = Math.max(0, (rules.meals_needed || 0) - (rules.leftover_slots || 0) - fixedCooked);
  for (const day of DAYS) {
    if (flexible <= 0) break;
    if (!(day in assignments)) {
      const recipe = take(null);
      assignments[day] = recipe ? recipe.id : null;
      flexible -= 1;
    }
  }
  return assignments;
}

// --- Grocery categories (first keyword match wins, top to bottom) ---------

const CATEGORY_KEYWORDS = [
  ["Produce", ["eggplant", "veggies"]],
  ["Spices & Seasonings", ["garlic powder", "onion powder"]],
  ["Pantry", ["fish sauce", "soy sauce", "coconut milk", "curry paste", "peanut",
    "seeds", "seed butter", "sesame oil", "sweet chili sauce", "teriyaki"]],
  ["Frozen", ["frozen"]],
  ["Canned & Jarred", ["canned", "1 can", "2 can", "can of", "(15 oz)", "(14 oz)",
    "(28 oz)", "chickpeas", "diced tomatoes", "sun-dried tomatoes", "olives",
    "capers", "tomato paste", "adobo", "chipotle", "applesauce", "bamboo shoots"]],
  ["Meat & Seafood", ["chicken", "beef", "sausage", "chorizo", "salmon", "tuna",
    "shrimp", "sardine", "bacon", "ham", "jerky", "turkey", "fish"]],
  ["Dairy & Eggs", ["egg", "milk", "cream", "yogurt", "butter", "cheese", "feta",
    "parmesan", "cheddar", "cottage", "mozzarella", "sour cream", "labneh"]],
  ["Bakery", ["bread", "tortilla", "naan", "bun", "cubed bread"]],
  ["Produce", ["onion", "garlic", "carrot", "celery", "potato", "spinach", "kale",
    "avocado", "lemon", "lime", "cucumber", "tomatoes", "tomato ", "apple",
    "banana", "berries", "blueberr", "cranberr", "pear", "orange", "fruit",
    "raisin", "date", "bell pepper", "red pepper", "peppers", "zucchini",
    "squash", "cauliflower", "broccoli", "brussels", "asparagus", "tofu",
    "mushroom", "shallot", "scallion", "green onion", "chives", "parsley",
    "cilantro", "basil", "dill,", "fresh dill", "fresh grated ginger",
    "grated/minced ginger", "minced ginger", "lime leaves", "edamame",
    "corn kernels", "seasonal vegetables", "green beans", "peas", "lettuce",
    "salsa"]],
  ["Spices & Seasonings", ["salt", "pepper", "cumin", "paprika", "oregano",
    "thyme", "rosemary", "cinnamon", "nutmeg", "turmeric", "ginger",
    "garam masala", "curry powder", "chili flakes", "seasoning", "bouillon",
    "dried basil", "dried parsley", "dill", "italian seasoning", "furikake",
    "vanilla"]],
  ["Pantry", ["flour", "oat", "rice", "pasta", "spaghetti", "noodle", "orzo", "quinoa", "farro",
    "lentil", "bean", "oil", "vinegar", "honey", "maple", "sugar", "cornstarch",
    "corn starch", "broth", "stock", "nut", "walnut", "pecan", "cashew",
    "granola", "coconut", "tamarind", "tahini", "hummus", "mayo", "mustard",
    "dijon", "ketchup", "yum yum", "eel sauce", "worcestershire", "hot sauce",
    "molasses", "baking powder", "baking soda", "grits", "nori", "seaweed",
    "acai", "chia", "flax", "hemp", "buckwheat", "chickpea flour",
    "chili garlic", "spicy mayo", "sesame"]],
];
export const CATEGORY_ORDER = ["Produce", "Meat & Seafood", "Dairy & Eggs",
  "Bakery", "Frozen", "Canned & Jarred", "Pantry", "Spices & Seasonings", "Other"];

export function categorize(ingredient) {
  const text = ingredient.toLowerCase();
  for (const [category, keywords] of CATEGORY_KEYWORDS) {
    if (keywords.some((k) => text.includes(k))) return category;
  }
  return "Other";
}

export function groceryList(recipes) {
  const byCategory = {};
  for (const recipe of recipes) {
    for (const ingredient of recipe.ingredients || []) {
      const category = categorize(ingredient);
      (byCategory[category] = byCategory[category] || [])
        .push(`${ingredient} (${recipe.name})`);
    }
  }
  return byCategory;
}

// --- Prep plan -------------------------------------------------------------

export function prepPlan(draftsByType, libraries, rulesByType) {
  const tasks = [];
  for (const [mealType, draft] of Object.entries(draftsByType)) {
    const rules = rulesByType[mealType] || {};
    const byId = new Map((libraries[mealType] || []).map((r) => [r.id, r]));
    for (const day of DAYS) {
      const value = draft.assignments[day];
      if (!value || value === "out" || value === "leftovers") continue;
      const recipe = byId.get(value);
      if (!recipe) continue;
      const time = recipe.time ? ` (${recipe.time})` : "";
      const label = `${recipe.name}${time}`;
      if ((recipe.time || "").toLowerCase().includes("night before")) {
        tasks.push(`Night before ${day}: start the ${mealType} ${label}`);
      } else if (rules.prep_style === "ahead") {
        tasks.push(`Prep day: make ${label} for ${day} ${mealType}`);
      } else {
        tasks.push(`${day}: cook ${label}`);
      }
    }
    for (const day of DAYS) {
      if (draft.assignments[day] === "leftovers") {
        tasks.push(`${day}: leftovers for ${mealType}, no cooking`);
      }
    }
  }
  return tasks;
}

// --- Export ----------------------------------------------------------------

function csvField(value) {
  const text = String(value == null ? "" : value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function buildCsv(weekOf, draftsByType, libraries, prep, groceries) {
  const rows = [["Meal Prep Planner", `Week of ${weekOf}`], []];
  const types = Object.keys(draftsByType);
  rows.push(["Day", ...types.map((t) => t[0].toUpperCase() + t.slice(1))]);
  for (const day of DAYS) {
    const row = [day];
    for (const type of types) {
      const value = draftsByType[type].assignments[day];
      const byId = new Map((libraries[type] || []).map((r) => [r.id, r]));
      row.push(value === "out" ? "Eating out"
        : value === "leftovers" ? "Leftovers"
        : value && byId.get(value) ? byId.get(value).name : "");
    }
    rows.push(row);
  }
  rows.push([], ["Prep plan"]);
  for (const task of prep) rows.push([task]);
  rows.push([], ["Grocery list"]);
  for (const category of CATEGORY_ORDER) {
    const items = groceries[category];
    if (!items) continue;
    rows.push([category]);
    for (const item of items) rows.push(["", item]);
  }
  return rows.map((row) => row.map(csvField).join(",")).join("\r\n");
}

// Screen flow and rendering. The order is: home -> choose -> for each chosen
// meal type (describe week -> add meals) -> build the plan together.

import { api, ApiError } from "./api.js";
import { store, emptyDoc, initSession, persist, loadGuestDoc, guestDocHasContent, clearGuestDoc } from "./store.js";
import { DAYS, nextFriday, recentIds, draftPlan, groceryList, prepPlan, buildCsv, CATEGORY_ORDER, ruleKind } from "./planner.js";

const countCooked = (rules) => rules.filter((r) => ruleKind(r.rule) === "cook").length;

const MEAL_TYPES = [
  { key: "breakfast", label: "Breakfast", plural: "breakfasts", emoji: "🍳",
    placeholder: "We eat the same quick breakfast on weekdays and cook something bigger on Saturday and Sunday." },
  { key: "lunch", label: "Lunch", plural: "lunches", emoji: "🥪",
    placeholder: "We pack 5 lunches for school. One big batch of soup covers most of the week." },
  { key: "dinner", label: "Dinner", plural: "dinners", emoji: "🍲",
    placeholder: "We need 5 dinners. Sunday is always red meat, Friday is fish, we eat leftovers twice, and Saturday we eat out." },
  { key: "snacks", label: "Snacks", plural: "snacks", emoji: "🍎",
    placeholder: "Two make-ahead snack batches a week, things the kids can grab on their own." },
];
const typeInfo = (key) => MEAL_TYPES.find((t) => t.key === key);

const $ = (id) => document.getElementById(id);

function show(screenId) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  $(screenId).classList.add("active");
  window.scrollTo(0, 0);
}

let toastTimer = null;
function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 4000);
}

function onSaveError() {
  toast("We could not save just now. Your latest change may not be stored.");
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text == null ? "" : String(text);
  return div.innerHTML;
}

// ---------------------------------------------------------------------------
// Session header
// ---------------------------------------------------------------------------

function renderSession() {
  const note = $("session-note");
  if (store.user) {
    note.innerHTML = `<span>${escapeHtml(store.user.email)}</span>
      <button class="btn-link" id="btn-logout">Log out</button>`;
    $("btn-logout").onclick = async () => {
      try { await api.logout(); } catch (err) { /* clearing locally anyway */ }
      store.user = null;
      store.doc = loadGuestDoc();
      renderSession();
      show("screen-home");
    };
    $("guest-note").hidden = true;
  } else {
    note.innerHTML = `<span>Guest</span>
      <button class="btn-link" id="btn-session-auth">Log in</button>`;
    $("btn-session-auth").onclick = () => openAuth("login");
    $("guest-note").hidden = false;
  }
}

// ---------------------------------------------------------------------------
// Auth modal
// ---------------------------------------------------------------------------

let authMode = "login";

function openAuth(mode) {
  authMode = mode;
  $("auth-error").textContent = "";
  $("auth-tab-login").setAttribute("aria-selected", String(mode === "login"));
  $("auth-tab-signup").setAttribute("aria-selected", String(mode === "signup"));
  $("auth-submit").textContent = mode === "login" ? "Log in" : "Create account";
  $("auth-import-note").classList.toggle("hidden", !(mode === "signup" && guestDocHasContent()));
  $("auth-modal").classList.remove("hidden");
  $("auth-email").focus();
}

function wireAuth() {
  $("auth-tab-login").onclick = () => openAuth("login");
  $("auth-tab-signup").onclick = () => openAuth("signup");
  $("auth-cancel").onclick = () => $("auth-modal").classList.add("hidden");
  $("auth-form").onsubmit = async (event) => {
    event.preventDefault();
    const email = $("auth-email").value.trim();
    const password = $("auth-password").value;
    $("auth-error").textContent = "";
    try {
      if (authMode === "signup") {
        const guestData = guestDocHasContent() ? loadGuestDoc() : null;
        const result = await api.signup(email, password, guestData);
        store.user = { email: result.email };
        if (guestData) clearGuestDoc();
        store.doc = { ...emptyDoc(), ...(await api.getData()) };
        toast(result.imported ? "Welcome. Your guest plans came with you."
                              : "Welcome. Your plans will be saved to your account.");
      } else {
        const result = await api.login(email, password);
        store.user = { email: result.email };
        store.doc = { ...emptyDoc(), ...(await api.getData()) };
        toast("Welcome back.");
      }
      $("auth-modal").classList.add("hidden");
      renderSession();
      if ($("screen-home").classList.contains("active")) {
        renderChoose();
        show("screen-choose");
      }
    } catch (err) {
      $("auth-error").textContent = err.message;
    }
  };
}

// ---------------------------------------------------------------------------
// Screen 2: choose what to prep
// ---------------------------------------------------------------------------

function renderChoose() {
  const wrap = $("meal-cards");
  wrap.innerHTML = "";
  for (const type of MEAL_TYPES) {
    const btn = document.createElement("button");
    btn.className = "meal-card";
    btn.setAttribute("aria-pressed", String(store.selectedTypes.includes(type.key)));
    btn.innerHTML = `<span class="emoji">${type.emoji}</span>${type.label}`;
    btn.onclick = () => {
      const idx = store.selectedTypes.indexOf(type.key);
      if (idx >= 0) store.selectedTypes.splice(idx, 1);
      else store.selectedTypes.push(type.key);
      store.selectedTypes.sort((a, b) =>
        MEAL_TYPES.findIndex((t) => t.key === a) - MEAL_TYPES.findIndex((t) => t.key === b));
      renderChoose();
    };
    wrap.appendChild(btn);
  }
  $("btn-choose-continue").disabled = store.selectedTypes.length === 0;
}

// ---------------------------------------------------------------------------
// Screen 3: describe your week
// ---------------------------------------------------------------------------

let pendingRules = null;
let pendingMock = false;
let chipRules = [];

function currentType() {
  return typeInfo(store.selectedTypes[store.setupIndex]);
}

function progressLabel() {
  const parts = store.selectedTypes.map((key, i) => {
    const label = typeInfo(key).label;
    return i === store.setupIndex ? `<span class="here">${label}</span>` : label;
  });
  return parts.join(" · ");
}

function startWeekScreen() {
  const type = currentType();
  $("week-progress").innerHTML = progressLabel();
  $("week-question").textContent = `Tell me how ${type.plural} work in your house.`;
  $("week-text").value = "";
  $("week-text").placeholder = type.placeholder;
  $("chip-count").value = "";
  $("chip-prep").value = "";
  $("chip-leftovers").value = "";
  chipRules = [];
  renderChipRules();
  // The free-text box always shows. If a week card was saved before, it
  // appears below, already filled in, so it can be confirmed or redescribed.
  $("week-input-panel").classList.remove("hidden");
  const existing = store.doc.week_rules[type.key];
  if (existing) {
    pendingRules = JSON.parse(JSON.stringify(existing));
    pendingMock = false; // a saved card is the user's own confirmed answers
    renderRulesCard();
    $("week-card-panel").classList.remove("hidden");
  } else {
    pendingRules = null;
    $("week-card-panel").classList.add("hidden");
  }
  show("screen-week");
}

function renderChipRules() {
  const wrap = $("chip-rules");
  wrap.innerHTML = "";
  chipRules.forEach((rule, i) => {
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.type = "button";
    chip.textContent = `${rule.day}: ${rule.rule} ✕`;
    chip.onclick = () => { chipRules.splice(i, 1); renderChipRules(); };
    wrap.appendChild(chip);
  });
}

function collectChips() {
  const chips = {};
  if ($("chip-count").value) chips.meals_needed = Number($("chip-count").value);
  if ($("chip-prep").value) chips.prep_style = $("chip-prep").value;
  if ($("chip-leftovers").value) chips.leftovers = $("chip-leftovers").value === "yes";
  if (chipRules.length) chips.fixed_rules = chipRules;
  return chips;
}

function chipsOnlyCard(type, chips) {
  // Deterministic fallback when the parsing service cannot be reached.
  const fixed = chips.fixed_rules || [];
  const mealsNeeded = chips.meals_needed || 5;
  const leftovers = chips.leftovers ? 2 : 0;
  return {
    meal_type: type.key,
    meals_needed: mealsNeeded,
    prep_style: chips.prep_style || "mixed",
    leftover_slots: chips.leftovers === false ? 0 : leftovers,
    fixed_rules: fixed,
    flexible_slots: Math.max(0, mealsNeeded - leftovers - countCooked(fixed)),
    notes: "",
  };
}

async function submitWeek() {
  const type = currentType();
  const text = $("week-text").value.trim();
  const chips = collectChips();
  if (!text && !Object.keys(chips).length) {
    toast("Write a sentence or use the quick answers first.");
    return;
  }
  const btn = $("btn-week-submit");
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner">Reading your week...</span>`;
  try {
    const result = await api.parseStructure(type.key, text, chips);
    pendingRules = result.rules;
    pendingMock = !!result.mock && !!text; // chips-only answers are exact either way
  } catch (err) {
    if (err.status === 429) { toast(err.message); btn.disabled = false; btn.textContent = "Plan my meals"; return; }
    if (err.status === 0 && Object.keys(chips).length) {
      pendingRules = chipsOnlyCard(type, chips);
      pendingMock = false;
      toast("We could not reach the parser, so we built the card from your quick answers.");
    } else {
      toast(err.message);
      btn.disabled = false;
      btn.textContent = "Plan my meals";
      return;
    }
  }
  btn.disabled = false;
  btn.textContent = "Plan my meals";
  renderRulesCard();
  $("week-input-panel").classList.add("hidden");
  $("week-card-panel").classList.remove("hidden");
}

function renderRulesCard() {
  const card = pendingRules;
  const wrap = $("week-card-fields");
  const prepOptions = [["ahead", "Prep ahead"], ["day_of", "Cook day of"], ["mixed", "A mix"]]
    .map(([v, l]) => `<option value="${v}" ${card.prep_style === v ? "selected" : ""}>${l}</option>`).join("");
  const dayOptions = (selected) => DAYS
    .map((d) => `<option ${d === selected ? "selected" : ""}>${d}</option>`).join("");
  wrap.innerHTML = `
    <div class="field-row">
      <div class="field"><label>Meals each week</label>
        <input type="number" id="rc-count" min="1" max="7" value="${card.meals_needed}"></div>
      <div class="field"><label>Prep style</label>
        <select id="rc-prep">${prepOptions}</select></div>
      <div class="field"><label>Leftover meals</label>
        <input type="number" id="rc-leftovers" min="0" max="6" value="${card.leftover_slots}"></div>
    </div>
    <label>Fixed rules</label>
    <ul class="rules-list" id="rc-rules">
      ${card.fixed_rules.map((rule, i) => `
        <li data-i="${i}">
          <select class="rc-rule-day" style="width:auto">${dayOptions(rule.day)}</select>
          <input type="text" class="rc-rule-text" value="${escapeHtml(rule.rule)}" style="width:55%">
          <button class="btn-link rc-rule-del" type="button">remove</button>
        </li>`).join("")}
    </ul>
    <button class="btn-link" id="rc-rule-add" type="button">Add a rule</button>
    <div class="field" style="margin-top:0.75rem"><label>Notes</label>
      <input type="text" id="rc-notes" value="${escapeHtml(card.notes || "")}"></div>
    <p class="muted" id="rc-flex"></p>`;
  $("week-mock-note").classList.toggle("hidden", !pendingMock);
  const type = currentType();
  const updateFlex = () => {
    const liveRules = [...wrap.querySelectorAll("#rc-rules li")].map((li) => ({
      day: li.querySelector(".rc-rule-day").value,
      rule: li.querySelector(".rc-rule-text").value.trim(),
    })).filter((r) => r.rule);
    const cooked = countCooked(liveRules);
    const total = Number($("rc-count").value || 0);
    const leftovers = Number($("rc-leftovers").value || 0);
    const flex = Math.max(0, total - leftovers - cooked);
    $("rc-flex").textContent =
      `That leaves ${flex} flexible ${flex === 1 ? "meal" : "meals"} we can fill from your library.`;
    const single = type.key === "snacks" ? "snack" : type.key;
    const prepText = { ahead: "prepped ahead", day_of: "cooked the day of",
      mixed: "some prepped ahead, some day of" }[$("rc-prep").value] || "";
    let summary = `${total} ${total === 1 ? single : type.plural} a week, ${prepText}`;
    if (leftovers > 0) summary += `, leftovers cover ${leftovers}`;
    summary += ".";
    for (const r of liveRules) summary += ` ${r.day}: ${r.rule}.`;
    $("week-summary").textContent = summary;
  };
  wrap.oninput = updateFlex;
  wrap.onchange = updateFlex;
  wrap.querySelectorAll(".rc-rule-del").forEach((btn) => {
    btn.onclick = () => { btn.closest("li").remove(); updateFlex(); };
  });
  $("rc-rule-add").onclick = () => {
    const li = document.createElement("li");
    li.innerHTML = `<select class="rc-rule-day" style="width:auto">${dayOptions("Sunday")}</select>
      <input type="text" class="rc-rule-text" value="" placeholder="always fish, eat out" style="width:55%">
      <button class="btn-link rc-rule-del" type="button">remove</button>`;
    li.querySelector(".rc-rule-del").onclick = () => { li.remove(); updateFlex(); };
    $("rc-rules").appendChild(li);
    updateFlex();
  };
  $("rc-count").oninput = updateFlex;
  $("rc-leftovers").oninput = updateFlex;
  updateFlex();
}

function confirmWeek() {
  const type = currentType();
  const fixedRules = [...document.querySelectorAll("#rc-rules li")].map((li) => ({
    day: li.querySelector(".rc-rule-day").value,
    rule: li.querySelector(".rc-rule-text").value.trim(),
  })).filter((r) => r.rule);
  const mealsNeeded = Math.min(7, Math.max(1, Number($("rc-count").value || 5)));
  const leftovers = Math.min(6, Math.max(0, Number($("rc-leftovers").value || 0)));
  store.doc.week_rules[type.key] = {
    meal_type: type.key,
    meals_needed: mealsNeeded,
    prep_style: $("rc-prep").value,
    leftover_slots: leftovers,
    fixed_rules: fixedRules,
    flexible_slots: Math.max(0, mealsNeeded - leftovers - countCooked(fixedRules)),
    notes: $("rc-notes").value.trim(),
  };
  persist(onSaveError);
  startMealsScreen();
}

// ---------------------------------------------------------------------------
// Screen 4: add your meals
// ---------------------------------------------------------------------------

let pendingRecipe = null;
let activeTag = null;

function startMealsScreen() {
  const type = currentType();
  $("meals-progress").innerHTML = progressLabel();
  $("meals-title").textContent = `Add the ${type.plural} your family eats`;
  $("library-title").textContent = `Your ${type.key === "snacks" ? "snack" : type.key} library`;
  $("meal-url").value = "";
  $("meal-text").value = "";
  $("library-search").value = "";
  activeTag = null;
  pendingRecipe = null;
  $("meal-review-panel").classList.add("hidden");
  renderLibrary();
  show("screen-meals");
}

function localRecipeCard(type, text) {
  // Deterministic fallback for typed recipes when the service is unreachable.
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const name = lines[0] || "Untitled recipe";
  const ingredients = [];
  let inIngredients = false;
  for (const line of lines.slice(1)) {
    const low = line.toLowerCase();
    if (low.startsWith("ingredient")) {
      inIngredients = true;
      const after = line.split(":").slice(1).join(":");
      if (after.trim()) ingredients.push(...after.split(",").map((s) => s.trim()).filter(Boolean));
      continue;
    }
    if (/^(steps?|directions?|instructions?)\b/.test(low)) { inIngredients = false; continue; }
    if (inIngredients || /^[-*•]/.test(line)) ingredients.push(line.replace(/^[-*•]\s*/, ""));
  }
  const servings = (text.match(/serv(?:es|ings?)[:\s]*(\d+)/i) || [])[1];
  return {
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "recipe",
    name, meal: type.key, source: "typed in",
    servings: servings ? Number(servings) : null,
    time: "", ingredients, tags: [],
  };
}

async function extractMeal() {
  const type = currentType();
  const linkMode = $("tab-link").getAttribute("aria-selected") === "true";
  const url = $("meal-url").value.trim();
  const text = $("meal-text").value.trim();
  if (linkMode && !url) { toast("Paste a recipe link first."); return; }
  if (!linkMode && !text) { toast("Type your recipe in first."); return; }
  const btn = $("btn-meal-extract");
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner">Reading the recipe...</span>`;
  try {
    const result = await api.extractRecipe(type.key, linkMode ? url : null, linkMode ? null : text);
    pendingRecipe = result.recipe;
  } catch (err) {
    if (err.status === 0 && !linkMode) {
      pendingRecipe = localRecipeCard(type, text);
      toast("We could not reach the reader, so we made a plain card from your text.");
    } else {
      toast(err.message);
      btn.disabled = false;
      btn.textContent = "Make a recipe card";
      return;
    }
  }
  btn.disabled = false;
  btn.textContent = "Make a recipe card";
  renderRecipeReview();
}

function renderRecipeReview() {
  const recipe = pendingRecipe;
  $("meal-review-fields").innerHTML = `
    <div class="field"><label>Name</label>
      <input type="text" id="rr-name" value="${escapeHtml(recipe.name)}"></div>
    <div class="field-row">
      <div class="field"><label>Servings</label>
        <input type="number" id="rr-servings" min="1" value="${recipe.servings || ""}"></div>
      <div class="field"><label>Time</label>
        <input type="text" id="rr-time" value="${escapeHtml(recipe.time || "")}"></div>
    </div>
    <div class="field"><label>Source</label>
      <input type="text" id="rr-source" value="${escapeHtml(recipe.source || "")}"></div>
    <div class="field"><label>Main ingredients (one per line)</label>
      <textarea id="rr-ingredients">${escapeHtml((recipe.ingredients || []).join("\n"))}</textarea></div>
    <div class="field"><label>Tags (comma separated)</label>
      <input type="text" id="rr-tags" value="${escapeHtml((recipe.tags || []).join(", "))}"></div>`;
  $("meal-review-panel").classList.remove("hidden");
  $("meal-review-panel").scrollIntoView({ behavior: "smooth" });
}

function saveRecipe() {
  const type = currentType();
  const library = store.doc.libraries[type.key];
  const name = $("rr-name").value.trim() || "Untitled recipe";
  let id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "recipe";
  while (library.some((r) => r.id === id)) id += "-2";
  library.push({
    id,
    name,
    meal: type.key,
    source: $("rr-source").value.trim(),
    servings: Number($("rr-servings").value) || null,
    time: $("rr-time").value.trim(),
    ingredients: $("rr-ingredients").value.split("\n").map((s) => s.trim()).filter(Boolean),
    tags: $("rr-tags").value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
  });
  persist(onSaveError);
  pendingRecipe = null;
  $("meal-review-panel").classList.add("hidden");
  $("meal-url").value = "";
  $("meal-text").value = "";
  renderLibrary();
  toast(`Saved. ${library.length} ${library.length === 1 ? "meal" : "meals"} in your library.`);
}

function renderLibrary() {
  const type = currentType();
  const library = store.doc.libraries[type.key] || [];
  const search = $("library-search").value.trim().toLowerCase();
  const allTags = [...new Set(library.flatMap((r) => r.tags || []))].sort();

  const tagWrap = $("library-tags");
  tagWrap.innerHTML = "";
  for (const tag of allTags) {
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.type = "button";
    chip.setAttribute("aria-pressed", String(tag === activeTag));
    chip.textContent = tag;
    chip.onclick = () => { activeTag = activeTag === tag ? null : tag; renderLibrary(); };
    tagWrap.appendChild(chip);
  }

  const grid = $("library-grid");
  grid.innerHTML = "";
  const shown = library.filter((r) =>
    (!search || r.name.toLowerCase().includes(search)
      || (r.ingredients || []).some((i) => i.toLowerCase().includes(search)))
    && (!activeTag || (r.tags || []).includes(activeTag)));
  if (!shown.length) {
    grid.innerHTML = `<p class="muted">${library.length ? "Nothing matches that search."
      : "No meals yet. Add your first one above."}</p>`;
  }
  for (const recipe of shown) {
    const card = document.createElement("div");
    card.className = "recipe-card";
    const meta = [recipe.servings ? `serves ${recipe.servings}` : "", recipe.time]
      .filter(Boolean).join(" · ");
    card.innerHTML = `
      <h3>${escapeHtml(recipe.name)}</h3>
      <div class="meta">${escapeHtml(meta)}</div>
      <div>${(recipe.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}</div>
      <div class="muted">${escapeHtml((recipe.ingredients || []).slice(0, 4).join(", "))}${(recipe.ingredients || []).length > 4 ? "…" : ""}</div>
      <div class="actions"><button class="btn-link rc-del">remove</button></div>`;
    card.querySelector(".rc-del").onclick = () => {
      const idx = library.findIndex((r) => r.id === recipe.id);
      if (idx >= 0) library.splice(idx, 1);
      persist(onSaveError);
      renderLibrary();
    };
    grid.appendChild(card);
  }
  const rules = store.doc.week_rules[type.key];
  const wanted = rules ? rules.flexible_slots + rules.fixed_rules.length : 1;
  $("btn-meals-continue").textContent = library.length === 0
    ? "Skip for now" : (store.setupIndex < store.selectedTypes.length - 1
      ? `Continue to ${typeInfo(store.selectedTypes[store.setupIndex + 1]).label.toLowerCase()}`
      : "Build my plan");
  $("btn-meals-continue").title = library.length < wanted
    ? "You can add more meals any time." : "";
}

function mealsContinue() {
  if (store.setupIndex < store.selectedTypes.length - 1) {
    store.setupIndex += 1;
    startWeekScreen();
  } else {
    startPlanScreen();
  }
}

// ---------------------------------------------------------------------------
// Screen 5: build the plan together
// ---------------------------------------------------------------------------

let activePlanType = null;

function startPlanScreen(redraft = true) {
  store.locked = false;
  $("plan-output").classList.add("hidden");
  $("chat-log").innerHTML = "";
  const weekOf = nextFriday();
  $("plan-week-label").textContent = `Week of ${weekOf} (weeks are labeled by their Friday)`;
  if (redraft) {
    store.drafts = {};
    for (const key of store.selectedTypes) {
      const rules = store.doc.week_rules[key] || chipsOnlyCard(typeInfo(key), {});
      store.drafts[key] = {
        week_of: weekOf,
        assignments: draftPlan(rules, store.doc.libraries[key] || [], store.doc.plan_history),
      };
    }
  }
  activePlanType = store.selectedTypes[0];
  renderPlanTabs();
  renderCalendar();
  addChat("app", "Here is a draft. Tell me what to change, or tap a day to change it yourself.");
  show("screen-plan");
}

function renderPlanTabs() {
  const tabs = $("plan-tabs");
  tabs.innerHTML = "";
  if (store.selectedTypes.length < 2) return;
  for (const key of store.selectedTypes) {
    const tab = document.createElement("button");
    tab.className = "tab";
    tab.setAttribute("aria-selected", String(key === activePlanType));
    tab.textContent = typeInfo(key).label;
    tab.onclick = () => { activePlanType = key; renderPlanTabs(); renderCalendar(); };
    tabs.appendChild(tab);
  }
}

function fixedRuleFor(key, day) {
  const rules = store.doc.week_rules[key];
  const rule = rules && rules.fixed_rules.find((r) => r.day === day);
  return rule ? rule.rule : "";
}

function renderCalendar() {
  const key = activePlanType;
  const draft = store.drafts[key];
  const byId = new Map((store.doc.libraries[key] || []).map((r) => [r.id, r]));
  const wrap = $("plan-calendar");
  wrap.innerHTML = "";
  for (const day of DAYS) {
    const value = draft.assignments[day];
    const row = document.createElement("div");
    row.className = "cal-row";
    const slot = document.createElement("button");
    slot.className = "cal-slot";
    slot.type = "button";
    const note = fixedRuleFor(key, day);
    if (value === "out") {
      slot.classList.add("slot-rest");
      slot.textContent = "Eating out";
    } else if (value === "leftovers") {
      slot.classList.add("slot-rest");
      slot.textContent = "Leftovers";
    } else if (value && byId.get(value)) {
      const recipe = byId.get(value);
      slot.innerHTML = `${escapeHtml(recipe.name)}
        <span class="slot-note">${escapeHtml([note, recipe.time].filter(Boolean).join(" · "))}</span>`;
      if (note) slot.classList.add("slot-pink");
    } else if (value === null && note) {
      slot.innerHTML = `Needs a pick<span class="slot-note">${escapeHtml(note)} (no matching meal in your library yet)</span>`;
    } else {
      slot.classList.add("slot-rest");
      slot.textContent = "Nothing planned";
    }
    slot.onclick = () => editSlot(day, slot);
    row.innerHTML = `<div class="cal-day">${day}</div>`;
    row.appendChild(slot);
    wrap.appendChild(row);
  }
}

function editSlot(day, slotEl) {
  if (store.locked) return;
  const key = activePlanType;
  const draft = store.drafts[key];
  const library = store.doc.libraries[key] || [];
  const current = draft.assignments[day];
  const select = document.createElement("select");
  select.innerHTML = `
    <option value="">Nothing planned</option>
    <option value="leftovers" ${current === "leftovers" ? "selected" : ""}>Leftovers</option>
    <option value="out" ${current === "out" ? "selected" : ""}>Eating out</option>
    ${library.map((r) => `<option value="${r.id}" ${current === r.id ? "selected" : ""}>${escapeHtml(r.name)}</option>`).join("")}`;
  slotEl.replaceWith(select);
  select.focus();
  const done = () => {
    draft.assignments[day] = select.value || null;
    renderCalendar();
  };
  select.onchange = done;
  select.onblur = done;
}

function addChat(who, text) {
  const log = $("chat-log");
  const msg = document.createElement("div");
  msg.className = `chat-msg ${who}`;
  msg.innerHTML = `<div class="bubble">${escapeHtml(text)}</div>`;
  log.appendChild(msg);
  log.scrollTop = log.scrollHeight;
}

async function sendChat(event) {
  event.preventDefault();
  const input = $("chat-input");
  const message = input.value.trim();
  if (!message || store.locked) return;
  input.value = "";
  addChat("you", message);
  const key = activePlanType;
  try {
    const result = await api.refinePlan({
      meal_type: key,
      rules: store.doc.week_rules[key] || {},
      library: (store.doc.libraries[key] || []).map((r) => ({ id: r.id, name: r.name, tags: r.tags || [] })),
      plan: { assignments: store.drafts[key].assignments },
      recent_ids: [...recentIds(store.doc.plan_history)],
      message,
    });
    store.drafts[key].assignments = { ...store.drafts[key].assignments, ...result.assignments };
    renderCalendar();
    addChat("app", result.reply);
  } catch (err) {
    addChat("app", err.status === 0
      ? "I cannot reach the server right now. You can still tap any day to change it yourself."
      : err.message);
  }
}

// --- Lock it in -------------------------------------------------------------

function lockPlan() {
  store.locked = true;
  const weekOf = store.drafts[store.selectedTypes[0]].week_of;
  const usedIds = [];
  for (const key of store.selectedTypes) {
    for (const value of Object.values(store.drafts[key].assignments)) {
      if (value && value !== "leftovers" && value !== "out") usedIds.push(value);
    }
  }
  const history = store.doc.plan_history;
  history.weeks = history.weeks.filter((w) => w.week_of !== weekOf);
  history.weeks.push({
    week_of: weekOf,
    used: usedIds,
    notes: `Planned ${store.selectedTypes.join(", ")} in the web app.`,
  });
  history.weeks.sort((a, b) => b.week_of.localeCompare(a.week_of));
  persist(onSaveError);
  renderOutputs(weekOf);
  $("plan-output").classList.remove("hidden");
  $("plan-output").scrollIntoView({ behavior: "smooth" });
  $("save-account-nudge").innerHTML = store.user ? ""
    : `This plan is saved on this device only. <button class="btn-link" id="nudge-signup">Create an account</button> to keep your plans.`;
  if (!store.user) $("nudge-signup").onclick = () => openAuth("signup");
}

function planRecipes() {
  const recipes = [];
  for (const key of store.selectedTypes) {
    const byId = new Map((store.doc.libraries[key] || []).map((r) => [r.id, r]));
    for (const value of Object.values(store.drafts[key].assignments)) {
      const recipe = value && byId.get(value);
      if (recipe && !recipes.includes(recipe)) recipes.push(recipe);
    }
  }
  return recipes;
}

function renderOutputs(weekOf) {
  // calendar table
  const types = store.selectedTypes;
  let html = `<table style="width:100%;border-collapse:collapse;font-size:0.92rem">
    <tr><th style="text-align:left;padding:0.3rem 0.4rem"></th>${types.map((t) =>
      `<th style="text-align:left;padding:0.3rem 0.4rem">${typeInfo(t).label}</th>`).join("")}</tr>`;
  for (const day of DAYS) {
    html += `<tr style="border-top:1px solid var(--line)"><td style="padding:0.3rem 0.4rem;font-weight:700;color:var(--sage-deep)">${day}</td>`;
    for (const key of types) {
      const value = store.drafts[key].assignments[day];
      const byId = new Map((store.doc.libraries[key] || []).map((r) => [r.id, r]));
      const label = value === "out" ? "Eating out" : value === "leftovers" ? "Leftovers"
        : value && byId.get(value) ? byId.get(value).name : "";
      html += `<td style="padding:0.3rem 0.4rem">${escapeHtml(label)}</td>`;
    }
    html += "</tr>";
  }
  html += "</table>";
  $("out-calendar").innerHTML = html;

  // prep plan
  const rulesByType = store.doc.week_rules;
  const tasks = prepPlan(store.drafts, store.doc.libraries, rulesByType);
  $("out-prep").innerHTML = tasks.length
    ? tasks.map((t) => `<li>${escapeHtml(t)}</li>`).join("")
    : `<li class="muted">Nothing to prep ahead this week.</li>`;

  // grocery list
  const groceries = groceryList(planRecipes());
  let groceryHtml = "";
  for (const category of CATEGORY_ORDER) {
    const items = groceries[category];
    if (!items) continue;
    groceryHtml += `<div class="grocery-cat"><h3>${category}</h3>
      <ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul></div>`;
  }
  $("out-grocery").innerHTML = groceryHtml || `<p class="muted">Your planned meals have no ingredients listed yet. Add ingredients to their cards to build the list.</p>`;
}

function exportCsv() {
  const weekOf = store.drafts[store.selectedTypes[0]].week_of;
  const groceries = groceryList(planRecipes());
  const prep = prepPlan(store.drafts, store.doc.libraries, store.doc.week_rules);
  const csv = buildCsv(weekOf, store.drafts, store.doc.libraries, prep, groceries);
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `meal-plan-week-of-${weekOf}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function wire() {
  $("nav-home").onclick = () => show("screen-home");
  $("btn-auth").onclick = () => openAuth("login");
  $("btn-guest").onclick = () => { renderChoose(); show("screen-choose"); };
  $("btn-choose-continue").onclick = () => {
    store.setupIndex = 0;
    startWeekScreen();
  };
  $("chip-rule-add").onclick = () => {
    const day = $("chip-rule-day").value;
    const rule = $("chip-rule-text").value.trim();
    if (!day || !rule) { toast("Pick a day and describe the rule."); return; }
    chipRules.push({ day, rule });
    $("chip-rule-text").value = "";
    renderChipRules();
  };
  $("btn-week-submit").onclick = submitWeek;
  $("btn-week-confirm").onclick = confirmWeek;
  $("btn-week-redo").onclick = () => {
    $("week-card-panel").classList.add("hidden");
    $("week-input-panel").classList.remove("hidden");
  };
  $("tab-link").onclick = () => {
    $("tab-link").setAttribute("aria-selected", "true");
    $("tab-type").setAttribute("aria-selected", "false");
    $("pane-link").classList.remove("hidden");
    $("pane-type").classList.add("hidden");
  };
  $("tab-type").onclick = () => {
    $("tab-link").setAttribute("aria-selected", "false");
    $("tab-type").setAttribute("aria-selected", "true");
    $("pane-link").classList.add("hidden");
    $("pane-type").classList.remove("hidden");
  };
  $("btn-meal-extract").onclick = extractMeal;
  $("btn-meal-save").onclick = saveRecipe;
  $("btn-meal-discard").onclick = () => {
    pendingRecipe = null;
    $("meal-review-panel").classList.add("hidden");
  };
  $("library-search").oninput = renderLibrary;
  $("btn-meals-continue").onclick = mealsContinue;
  $("chat-form").onsubmit = sendChat;
  $("btn-lock").onclick = lockPlan;
  $("btn-redraft").onclick = () => startPlanScreen(true);
  $("btn-export-csv").onclick = exportCsv;
  $("btn-print").onclick = () => window.print();
  $("btn-new-week").onclick = () => {
    store.drafts = {};
    store.locked = false;
    store.setupIndex = 0;
    renderChoose();
    show("screen-choose");
  };
  wireAuth();
}

async function main() {
  wire();
  await initSession();
  renderSession();
  show("screen-home");
}

main();

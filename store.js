// App state. Guests persist to localStorage; logged-in users sync to the
// backend (debounced). The document shape mirrors meal-planner/data/:
// libraries like recipes.json entries, plan_history like state.json.

import { api } from "./api.js";

const GUEST_KEY = "mpp:doc";

export function emptyDoc() {
  return {
    profile: {},
    libraries: { breakfast: [], lunch: [], dinner: [], snacks: [] },
    week_rules: {},
    plan_history: { weeks: [] },
  };
}

export const store = {
  user: null,          // {email} or null
  doc: emptyDoc(),
  // transient, not saved
  selectedTypes: [],   // e.g. ["dinner", "lunch"]
  setupIndex: 0,       // which selected type is being set up
  drafts: {},          // mealType -> {week_of, assignments: {Day: id|"leftovers"|"out"|null}}
  locked: false,
};

let saveTimer = null;

export function loadGuestDoc() {
  try {
    const raw = localStorage.getItem(GUEST_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const base = emptyDoc();
      for (const key of Object.keys(base)) {
        if (parsed && typeof parsed[key] === typeof base[key]) base[key] = parsed[key];
      }
      return base;
    }
  } catch (err) { /* corrupted storage; start fresh */ }
  return emptyDoc();
}

export function guestDocHasContent() {
  const doc = loadGuestDoc();
  const anyRecipes = Object.values(doc.libraries).some((list) => list.length > 0);
  return anyRecipes || Object.keys(doc.week_rules).length > 0
    || doc.plan_history.weeks.length > 0;
}

export function clearGuestDoc() {
  localStorage.removeItem(GUEST_KEY);
}

export function persist(onError) {
  if (store.user) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      api.putData(store.doc).catch((err) => onError && onError(err));
    }, 800);
  } else {
    try {
      localStorage.setItem(GUEST_KEY, JSON.stringify(store.doc));
    } catch (err) { onError && onError(err); }
  }
}

export async function initSession() {
  try {
    const { user } = await api.me();
    if (user) {
      store.user = user;
      store.doc = { ...emptyDoc(), ...(await api.getData()) };
      return;
    }
  } catch (err) { /* backend unreachable: run as guest */ }
  store.user = null;
  store.doc = loadGuestDoc();
}

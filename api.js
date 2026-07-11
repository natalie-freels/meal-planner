// Backend calls. Every request carries credentials so the session cookie
// (login or guest rate-limit id) travels with it.

const BASE = window.MEAL_PLANNER_API || "";

async function call(method, path, body) {
  let resp;
  try {
    resp = await fetch(BASE + path, {
      method,
      credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new ApiError("We could not reach the server. Check your connection and try again.", 0);
  }
  let data = null;
  try { data = await resp.json(); } catch (err) { /* non-JSON error page */ }
  if (!resp.ok) {
    const message = (data && data.error) || "Something went wrong. Please try again.";
    throw new ApiError(message, resp.status);
  }
  return data;
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export const api = {
  me: () => call("GET", "/api/auth/me"),
  signup: (email, password, guestData) =>
    call("POST", "/api/auth/signup", { email, password, guest_data: guestData }),
  login: (email, password) => call("POST", "/api/auth/login", { email, password }),
  logout: () => call("POST", "/api/auth/logout"),
  getData: () => call("GET", "/api/data"),
  putData: (doc) => call("PUT", "/api/data", doc),
  parseStructure: (mealType, text, chips) =>
    call("POST", "/api/llm/parse-structure", { meal_type: mealType, text, chips }),
  extractRecipe: (mealType, url, text) =>
    call("POST", "/api/llm/extract-recipe", { meal_type: mealType, url, text }),
  refinePlan: (payload) => call("POST", "/api/llm/refine-plan", payload),
};

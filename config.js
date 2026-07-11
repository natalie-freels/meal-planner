// Where the backend lives. When the page is served from GitHub Pages it
// uses the Replit backend below; served anywhere else (local development)
// it talks to the same server that serves the page.
window.MEAL_PLANNER_API = window.location.hostname.endsWith("github.io")
  ? "https://67fedd53-e75f-43d7-9df2-d470b8442de7-00-3myhew5f2mk7t.worf.replit.dev"
  : "";

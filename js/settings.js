// Settings live only in this device's localStorage. They are never written to
// the repository.
const KEY = "recipe-tracker-settings";

function guessRepoFromLocation() {
  // https://<owner>.github.io/<repo>/  ->  { owner, repo }
  const host = location.hostname;
  const m = host.match(/^([^.]+)\.github\.io$/i);
  if (!m) return { owner: "", repo: "" };
  const seg = location.pathname.split("/").filter(Boolean)[0] || `${m[1]}.github.io`;
  return { owner: m[1], repo: seg };
}

export const DEFAULT_MODEL = "claude-haiku-5-5";

// Models offered in Settings, cheapest first. Approximate cost to read a
// one-page recipe, from published per-token prices.
export const MODELS = [
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (about 0.3¢ per recipe)" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (about 3-6¢ per recipe)" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 (about 5-12¢ per recipe, most accurate)" },
];

export function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { saved = {}; }
  const guess = guessRepoFromLocation();
  return {
    githubToken: "",
    owner: guess.owner,
    repo: guess.repo,
    branch: "main",
    anthropicKey: "",
    model: DEFAULT_MODEL,
    ...saved,
  };
}

export function saveSettings(s) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export function isConfigured(s = loadSettings()) {
  return Boolean(s.githubToken && s.owner && s.repo && s.branch);
}

export function hasAi(s = loadSettings()) {
  return Boolean(s.anthropicKey);
}

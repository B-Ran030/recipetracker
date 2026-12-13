// Minimal GitHub REST client for reading and committing recipe files.
import { loadSettings } from "./settings.js";
import { blobToBase64 } from "./images.js";

const API = "https://api.github.com";

export class GitHubError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function cfg() {
  const s = loadSettings();
  return { token: s.githubToken, owner: s.owner, repo: s.repo, branch: s.branch || "main" };
}

async function gh(path, { method = "GET", body, accept = "application/vnd.github+json", raw = false } = {}) {
  const { token } = cfg();
  const res = await fetch(`${API}${path}`, {
    method,
    cache: "no-store",
    headers: {
      Accept: accept,
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try { const j = await res.json(); if (j.message) msg = `${j.message} (${res.status})`; } catch {}
    throw new GitHubError(msg, res.status);
  }
  if (raw) return res;
  if (res.status === 204) return null;
  return res.json();
}

const repoPath = () => { const { owner, repo } = cfg(); return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`; };
const encPath = (p) => p.split("/").map(encodeURIComponent).join("/");

/** Check the token can see the repo and write to it. */
export async function checkAccess() {
  const info = await gh(repoPath());
  const canPush = info.permissions ? Boolean(info.permissions.push) : true;
  return { fullName: info.full_name, private: info.private, canPush, defaultBranch: info.default_branch };
}

/** Read a JSON file from the repo, or return `fallback` if it doesn't exist. */
export async function readJson(path, fallback = null) {
  const { branch } = cfg();
  try {
    const res = await gh(`${repoPath()}/contents/${encPath(path)}?ref=${encodeURIComponent(branch)}`, {
      accept: "application/vnd.github.raw+json", raw: true,
    });
    return JSON.parse(await res.text());
  } catch (e) {
    if (e.status === 404) return fallback;
    throw e;
  }
}

// Image bytes are cached on the device so lists don't re-download thumbnails.
const IMG_CACHE = "recipe-images-v1";
const memo = new Map();

/** Return an object URL for an image stored in the repo. */
export async function imageUrl(path) {
  if (!path) return "";
  if (memo.has(path)) return memo.get(path);
  const p = (async () => {
    const { owner, repo, branch } = cfg();
    const key = `https://cache.local/${owner}/${repo}/${branch}/${path}`;
    let blob;
    const cache = "caches" in self ? await caches.open(IMG_CACHE) : null;
    const hit = cache && (await cache.match(key));
    if (hit) blob = await hit.blob();
    else {
      const res = await gh(`${repoPath()}/contents/${encPath(path)}?ref=${encodeURIComponent(branch)}`, {
        accept: "application/vnd.github.raw+json", raw: true,
      });
      blob = await res.blob();
      if (cache) await cache.put(key, new Response(blob, { headers: { "Content-Type": blob.type || "image/jpeg" } }));
    }
    return URL.createObjectURL(blob);
  })();
  memo.set(path, p);
  p.catch(() => memo.delete(path));
  return p;
}

/** Seed the image cache with bytes we just uploaded. */
export async function primeImage(path, blob) {
  const { owner, repo, branch } = cfg();
  if ("caches" in self) {
    const cache = await caches.open(IMG_CACHE);
    await cache.put(`https://cache.local/${owner}/${repo}/${branch}/${path}`, new Response(blob, { headers: { "Content-Type": "image/jpeg" } }));
  }
  memo.set(path, Promise.resolve(URL.createObjectURL(blob)));
}

/**
 * Commit several files in a single commit.
 *
 * `build` is called with nothing and must return
 *   { message, files: [{ path, text } | { path, blob }], deletes: [path] }.
 * It is called again if the branch moved while we were committing, so it
 * should re-read anything it merges (like data/index.json).
 */
export async function commit(build, { attempts = 3 } = {}) {
  const { branch } = cfg();
  const base = repoPath();
  const blobShas = new Map(); // upload each binary once even if we retry

  for (let attempt = 1; ; attempt++) {
    const { message, files = [], deletes = [] } = await build();
    const ref = await gh(`${base}/git/ref/heads/${encodeURIComponent(branch)}`);
    const headSha = ref.object.sha;
    const head = await gh(`${base}/git/commits/${headSha}`);

    const tree = [];
    for (const f of files) {
      if (f.blob) {
        let sha = blobShas.get(f.blob);
        if (!sha) {
          const b = await gh(`${base}/git/blobs`, { method: "POST", body: { content: await blobToBase64(f.blob), encoding: "base64" } });
          sha = b.sha;
          blobShas.set(f.blob, sha);
        }
        tree.push({ path: f.path, mode: "100644", type: "blob", sha });
      } else {
        tree.push({ path: f.path, mode: "100644", type: "blob", content: f.text });
      }
    }
    for (const path of deletes) tree.push({ path, mode: "100644", type: "blob", sha: null });

    const newTree = await gh(`${base}/git/trees`, { method: "POST", body: { base_tree: head.tree.sha, tree } });
    const newCommit = await gh(`${base}/git/commits`, {
      method: "POST", body: { message, tree: newTree.sha, parents: [headSha] },
    });
    try {
      await gh(`${base}/git/refs/heads/${encodeURIComponent(branch)}`, {
        method: "PATCH", body: { sha: newCommit.sha, force: false },
      });
      return newCommit.sha;
    } catch (e) {
      // 422 = not a fast-forward: someone else committed first. Rebuild and retry.
      if (e.status === 422 && attempt < attempts) continue;
      throw e;
    }
  }
}

/** List file paths under a folder (used when deleting a recipe). */
export async function listDir(path) {
  const { branch } = cfg();
  try {
    const items = await gh(`${repoPath()}/contents/${encPath(path)}?ref=${encodeURIComponent(branch)}`);
    return Array.isArray(items) ? items.filter((i) => i.type === "file").map((i) => i.path) : [];
  } catch (e) {
    if (e.status === 404) return [];
    throw e;
  }
}

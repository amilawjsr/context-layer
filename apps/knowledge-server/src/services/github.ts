import type { Env } from "../types";

const GH_API = "https://api.github.com";

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/\s+/g, "");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export class GitHubClient {
  private readonly env: Env;
  private cachedToken: { token: string; expiresAt: number } | null = null;

  constructor(env: Env) {
    this.env = env;
  }

  private async getToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAt - 60_000) {
      return this.cachedToken.token;
    }

    // Option 1: GitHub App Installation Token (watches all repos in account)
    if (
      this.env.GITHUB_APP_ID &&
      this.env.GITHUB_APP_PRIVATE_KEY &&
      this.env.GITHUB_APP_INSTALLATION_ID
    ) {
      const now = Math.floor(Date.now() / 1000);
      const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
      const payload = base64UrlEncode(
        JSON.stringify({
          iat: now - 60,
          exp: now + 540,
          iss: this.env.GITHUB_APP_ID,
        })
      );
      const signingInput = `${header}.${payload}`;
      const key = await crypto.subtle.importKey(
        "pkcs8",
        pemToArrayBuffer(this.env.GITHUB_APP_PRIVATE_KEY),
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const sig = await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        key,
        new TextEncoder().encode(signingInput)
      );
      const jwt = `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;

      const res = await fetch(
        `${GH_API}/app/installations/${this.env.GITHUB_APP_INSTALLATION_ID}/access_tokens`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${jwt}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "context-layer-knowledge-server",
          },
        }
      );
      if (!res.ok) {
        throw new Error(`GitHub App token exchange failed (${res.status}): ${await res.text()}`);
      }
      const data = (await res.json()) as { token: string; expires_at: string };
      this.cachedToken = {
        token: data.token,
        expiresAt: new Date(data.expires_at).getTime(),
      };
      return data.token;
    }

    // Option 2: Personal Access Token
    if (this.env.GITHUB_TOKEN) {
      return this.env.GITHUB_TOKEN;
    }

    throw new Error("Neither GITHUB_TOKEN nor GitHub App credentials are configured");
  }

  async api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.getToken();
    const res = await fetch(`${GH_API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "context-layer-knowledge-server",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`GitHub ${init.method ?? "GET"} ${path} failed (${res.status}): ${text}`);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  async listUserRepos(owner: string): Promise<Array<{ full_name: string; default_branch: string; description: string | null; pushed_at: string; private: boolean; language: string | null }>> {
    // Try /user/repos first (includes private repos when authenticated as owner), fallback to /users/:owner/repos
    try {
      const repos = await this.api<Array<{ full_name: string; default_branch: string; description: string | null; pushed_at: string; private: boolean; language: string | null }>>(
        `/user/repos?affiliation=owner&sort=pushed&per_page=100`
      );
      return repos;
    } catch {
      return this.api(`/users/${owner}/repos?sort=pushed&per_page=100`);
    }
  }

  async getCommitDetails(repo: string, sha: string): Promise<{
    sha: string;
    commit: { message: string; author: { name: string; date: string } };
    files?: Array<{ filename: string; status: string; additions: number; deletions: number; patch?: string }>;
  }> {
    return this.api(`/repos/${repo}/commits/${sha}`);
  }

  async getPullRequestFiles(repo: string, prNumber: number): Promise<Array<{ filename: string; status: string; additions: number; deletions: number; patch?: string }>> {
    return this.api(`/repos/${repo}/pulls/${prNumber}/files?per_page=50`);
  }

  async getFileContent(repo: string, path: string, ref?: string): Promise<{ content: string; sha: string } | null> {
    try {
      const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
      const data = await this.api<{ content?: string; encoding?: string; sha: string }>(
        `/repos/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}${q}`
      );
      if (!data.content) return null;
      const decoded = atob(data.content.replace(/\n/g, ""));
      const bytes = Uint8Array.from(decoded, (c) => c.charCodeAt(0));
      return { content: new TextDecoder().decode(bytes), sha: data.sha };
    } catch {
      return null;
    }
  }

  async listMarkdownFilesInRepo(repo: string, branch = "main"): Promise<Array<{ path: string; sha: string }>> {
    const tree = await this.api<{ tree: Array<{ path: string; type: string; sha: string }> }>(
      `/repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`
    );
    return tree.tree
      .filter((item) => item.type === "blob" && item.path.startsWith("notes/") && item.path.endsWith(".md"))
      .map((item) => ({ path: item.path, sha: item.sha }));
  }

  async getDefaultBranch(repo: string): Promise<string> {
    const info = await this.api<{ default_branch: string }>(`/repos/${repo}`);
    return info.default_branch || "main";
  }

  /**
   * Creates a branch in knowledge-repo, commits one or more atomic notes,
   * and opens a Pull Request for review (optionally auto-merging if configured).
   */
  async openKnowledgeNotePR(params: {
    knowledgeRepo: string;
    branchName: string;
    prTitle: string;
    prBody: string;
    files: Array<{ path: string; content: string; message: string }>;
    autoMerge?: boolean;
  }): Promise<{ prUrl: string; prNumber: number; merged: boolean }> {
    const baseBranch = await this.getDefaultBranch(params.knowledgeRepo);
    const baseRef = await this.api<{ object: { sha: string } }>(
      `/repos/${params.knowledgeRepo}/git/ref/heads/${baseBranch}`
    );

    // Create feature branch
    await this.api(`/repos/${params.knowledgeRepo}/git/refs`, {
      method: "POST",
      body: JSON.stringify({
        ref: `refs/heads/${params.branchName}`,
        sha: baseRef.object.sha,
      }),
    });

    // Commit each file to the new branch
    for (const file of params.files) {
      const existing = await this.getFileContent(params.knowledgeRepo, file.path, params.branchName);
      const encoded = btoa(
        String.fromCharCode(...new TextEncoder().encode(file.content))
      );
      await this.api(
        `/repos/${params.knowledgeRepo}/contents/${file.path.split("/").map(encodeURIComponent).join("/")}`,
        {
          method: "PUT",
          body: JSON.stringify({
            message: file.message,
            content: encoded,
            branch: params.branchName,
            ...(existing?.sha ? { sha: existing.sha } : {}),
          }),
        }
      );
    }

    // Open Pull Request
    const pr = await this.api<{ html_url: string; number: number }>(
      `/repos/${params.knowledgeRepo}/pulls`,
      {
        method: "POST",
        body: JSON.stringify({
          title: params.prTitle,
          head: params.branchName,
          base: baseBranch,
          body: params.prBody,
        }),
      }
    );

    let merged = false;
    if (params.autoMerge) {
      try {
        await this.api(`/repos/${params.knowledgeRepo}/pulls/${pr.number}/merge`, {
          method: "PUT",
          body: JSON.stringify({ merge_method: "squash" }),
        });
        merged = true;
      } catch {
        merged = false;
      }
    }

    return { prUrl: pr.html_url, prNumber: pr.number, merged };
  }
}

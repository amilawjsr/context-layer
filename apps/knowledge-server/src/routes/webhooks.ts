import { Hono } from "hono";
import { runAuthoringAgent } from "../agents/authoring";
import { runIngestionAgentForPaths } from "../agents/ingestion";
import { logJson, verifyGitHubSignature } from "../config";
import type { Env, GitHubEventContext } from "../types";

export const webhooksRouter = new Hono<{ Bindings: Env }>();

webhooksRouter.post("/github", async (c) => {
  const rawBody = await c.req.text();
  const signature = c.req.header("X-Hub-Signature-256");
  const eventName = c.req.header("X-GitHub-Event") ?? "unknown";
  const deliveryId = c.req.header("X-GitHub-Delivery") ?? crypto.randomUUID();

  const valid = await verifyGitHubSignature(rawBody, signature, c.env.GITHUB_WEBHOOK_SECRET);
  if (!valid) {
    logJson("warn", "webhook.invalid_signature", { deliveryId, eventName });
    return c.json({ error: "Invalid webhook signature" }, 401);
  }

  if (eventName === "ping") {
    return c.json({ ok: true, message: "pong", deliveryId });
  }

  let payload: Record<string, any>;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  const repoFullName: string = payload?.repository?.full_name ?? "";
  if (!repoFullName) {
    return c.json({ ok: true, ignored: true, reason: "No repository in payload" });
  }

  const isKnowledgeRepo =
    repoFullName.toLowerCase() === c.env.KNOWLEDGE_REPO.toLowerCase();

  // Case A: Push to knowledge-repo default branch -> run Ingestion Agent asynchronously
  if (isKnowledgeRepo) {
    if (eventName === "push") {
      const defaultBranch = payload.repository?.default_branch || "main";
      const ref: string = payload.ref ?? "";
      if (ref !== `refs/heads/${defaultBranch}`) {
        return c.json({ ok: true, ignored: true, reason: "Non-default branch push on knowledge-repo" });
      }

      const commits: Array<{ added?: string[]; modified?: string[]; removed?: string[] }> =
        payload.commits ?? [];
      const addedOrModified = commits.flatMap((cm) => [...(cm.added ?? []), ...(cm.modified ?? [])]);
      const removed = commits.flatMap((cm) => cm.removed ?? []);

      c.executionCtx.waitUntil(
        runIngestionAgentForPaths(c.env, {
          addedOrModified,
          removed,
          ref: defaultBranch,
        }).catch((err) => {
          logJson("error", "webhook.ingestion_failed", {
            deliveryId,
            error: err instanceof Error ? err.message : String(err),
          });
        })
      );

      return c.json(
        {
          ok: true,
          accepted: true,
          agent: "ingestion",
          deliveryId,
          filesQueued: addedOrModified.length + removed.length,
        },
        202
      );
    }

    return c.json({ ok: true, ignored: true, reason: `Ignored ${eventName} on knowledge-repo` });
  }

  // Case B: Events on any other repository in user's GitHub account -> run Authoring Agent asynchronously
  let eventCtx: GitHubEventContext | null = null;

  if (eventName === "push") {
    if (payload.deleted) {
      return c.json({ ok: true, ignored: true, reason: "Branch deletion" });
    }
    const headCommit = payload.head_commit;
    if (!headCommit) {
      return c.json({ ok: true, ignored: true, reason: "No head commit" });
    }
    eventCtx = {
      deliveryId,
      eventType: "push",
      repo: repoFullName,
      ref: payload.ref,
      commitSha: headCommit.id,
      title: headCommit.message?.split("\n")[0] ?? "Push event",
      description: headCommit.message ?? "",
      author: headCommit.author?.username || headCommit.author?.name || payload.pusher?.name,
      commits: (payload.commits ?? []).map((cm: any) => ({
        sha: cm.id,
        message: cm.message,
        added: cm.added ?? [],
        modified: cm.modified ?? [],
        removed: cm.removed ?? [],
      })),
    };
  } else if (eventName === "pull_request") {
    const action = payload.action;
    if (!["opened", "synchronize", "closed"].includes(action)) {
      return c.json({ ok: true, ignored: true, reason: `PR action ${action} ignored` });
    }
    if (action === "closed" && !payload.pull_request?.merged) {
      return c.json({ ok: true, ignored: true, reason: "PR closed without merge" });
    }
    eventCtx = {
      deliveryId,
      eventType: "pull_request",
      repo: repoFullName,
      ref: payload.pull_request?.head?.ref,
      commitSha: payload.pull_request?.merge_commit_sha || payload.pull_request?.head?.sha,
      prNumber: payload.pull_request?.number,
      title: `PR #${payload.pull_request?.number} (${action}): ${payload.pull_request?.title}`,
      description: payload.pull_request?.body ?? "",
      author: payload.pull_request?.user?.login,
    };
  } else if (eventName === "repository" && payload.action === "created") {
    eventCtx = {
      deliveryId,
      eventType: "repository",
      repo: repoFullName,
      ref: payload.repository?.default_branch ?? "main",
      title: `New repository created: ${repoFullName}`,
      description: payload.repository?.description ?? "Newly created repository.",
      author: payload.sender?.login,
    };
  } else if (eventName === "release" && payload.action === "published") {
    eventCtx = {
      deliveryId,
      eventType: "release",
      repo: repoFullName,
      ref: payload.release?.tag_name,
      title: `Release ${payload.release?.tag_name}: ${payload.release?.name ?? ""}`,
      description: payload.release?.body ?? "",
      author: payload.sender?.login,
    };
  }

  if (!eventCtx) {
    return c.json({ ok: true, ignored: true, reason: `Unhandled event ${eventName}` });
  }

  c.executionCtx.waitUntil(
    runAuthoringAgent(c.env, eventCtx).catch((err) => {
      logJson("error", "webhook.authoring_failed", {
        deliveryId,
        repo: repoFullName,
        error: err instanceof Error ? err.message : String(err),
      });
    })
  );

  return c.json(
    {
      ok: true,
      accepted: true,
      agent: "authoring",
      deliveryId,
      repo: repoFullName,
      eventType: eventCtx.eventType,
    },
    202
  );
});

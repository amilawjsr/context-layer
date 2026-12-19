import { sha256Hex, slugify } from "../config";
import type { EdgeRelation, NoteFrontmatter, NoteType, ParsedKnowledgeNote } from "../types";

export interface MarkdownChunk {
  chunkIndex: number;
  heading: string;
  content: string;
}

/**
 * Extracts [[wikilinks]] and [[target|alias]] from Markdown body.
 */
export function extractWikilinks(markdown: string): string[] {
  const regex = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
  const links = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    const cleaned = match[1].trim().replace(/\.md$/, "");
    if (cleaned) links.add(cleaned);
  }
  return [...links];
}

/**
 * Lightweight, Worker-safe YAML frontmatter parser tailored for atomic knowledge notes.
 * Supports scalar values, inline arrays, block string lists, and object lists (entities/relations).
 */
export function parseYamlFrontmatter(yamlBlock: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const lines = yamlBlock.split(/\r?\n/);

  let currentKey: string | null = null;
  let currentList: unknown[] | null = null;
  let currentObj: Record<string, unknown> | null = null;

  const parseScalar = (raw: string): unknown => {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed === "null" || trimmed === "~") return "";
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1).replace(/\\"/g, '"');
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const inner = trimmed.slice(1, -1).trim();
      if (!inner) return [];
      return inner.split(",").map((s) => parseScalar(s));
    }
    return trimmed;
  };

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;

    // Top-level key: value
    const topMatch = /^([a-zA-Z0-9_]+):\s*(.*)$/.exec(line);
    if (topMatch) {
      currentObj = null;
      currentKey = topMatch[1];
      const val = topMatch[2].trim();
      if (val === "") {
        currentList = [];
        result[currentKey] = currentList;
      } else {
        currentList = null;
        result[currentKey] = parseScalar(val);
      }
      continue;
    }

    // List item under currentKey
    const listMatch = /^\s*-\s+(.*)$/.exec(line);
    if (listMatch && currentKey && Array.isArray(result[currentKey])) {
      const itemText = listMatch[1].trim();
      const kvMatch = /^([a-zA-Z0-9_]+):\s*(.*)$/.exec(itemText);
      if (kvMatch) {
        currentObj = { [kvMatch[1]]: parseScalar(kvMatch[2]) };
        (result[currentKey] as unknown[]).push(currentObj);
      } else {
        currentObj = null;
        (result[currentKey] as unknown[]).push(parseScalar(itemText));
      }
      continue;
    }

    // Nested property of currentObj inside list
    const nestedMatch = /^\s+([a-zA-Z0-9_]+):\s*(.*)$/.exec(line);
    if (nestedMatch && currentObj) {
      currentObj[nestedMatch[1]] = parseScalar(nestedMatch[2]);
    }
  }

  return result;
}

export async function parseKnowledgeNote(
  filePath: string,
  rawContent: string
): Promise<ParsedKnowledgeNote> {
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(rawContent);
  const rawFm = fmMatch ? parseYamlFrontmatter(fmMatch[1]) : {};
  const body = (fmMatch ? fmMatch[2] : rawContent).trim();

  const defaultId = filePath
    .replace(/^notes\//, "")
    .replace(/\.md$/i, "");

  const toStringArray = (val: unknown): string[] =>
    Array.isArray(val) ? val.map((v) => String(v).trim()).filter(Boolean) : [];

  const entities = Array.isArray(rawFm.entities)
    ? rawFm.entities
        .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
        .map((e) => ({
          id: slugify(String(e.id || e.label || "entity")),
          label: String(e.label || e.id || "Unknown"),
          type: (String(e.type || "concept") as NoteFrontmatter["entities"][number]["type"]),
        }))
    : [];

  const relations = Array.isArray(rawFm.relations)
    ? rawFm.relations
        .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
        .map((r) => ({
          target: String(r.target || "").trim(),
          relation: (String(r.relation || "RELATES_TO").toUpperCase() as EdgeRelation),
        }))
        .filter((r) => r.target.length > 0)
    : [];

  const firstHeading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();

  const frontmatter: NoteFrontmatter = {
    id: String(rawFm.id || defaultId),
    title: String(rawFm.title || firstHeading || defaultId),
    repo: String(rawFm.repo || "unknown/unknown"),
    type: (String(rawFm.type || "concept") as NoteType),
    summary: String(rawFm.summary || body.slice(0, 220).replace(/\s+/g, " ")),
    tags: toStringArray(rawFm.tags),
    entities,
    relations,
    source_commits: toStringArray(rawFm.source_commits),
    source_prs: toStringArray(rawFm.source_prs),
    source_files: toStringArray(rawFm.source_files),
    confidence: typeof rawFm.confidence === "number" ? rawFm.confidence : 0.9,
    updated_at: String(rawFm.updated_at || new Date().toISOString()),
  };

  const wikilinks = extractWikilinks(body);
  const contentHash = await sha256Hex(rawContent);

  return {
    frontmatter,
    body,
    rawContent,
    filePath,
    wikilinks,
    contentHash,
  };
}

/**
 * Serializes frontmatter + markdown body into a clean atomic knowledge note,
 * enforcing the maxLines limit (default <= 200 lines).
 */
export function serializeKnowledgeNote(
  fm: NoteFrontmatter,
  body: string,
  maxLines = 200
): string {
  const esc = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

  const lines: string[] = [
    "---",
    `id: ${esc(fm.id)}`,
    `title: ${esc(fm.title)}`,
    `repo: ${esc(fm.repo)}`,
    `type: ${fm.type}`,
    `summary: ${esc(fm.summary)}`,
    `tags: [${fm.tags.map(esc).join(", ")}]`,
  ];

  if (fm.entities.length > 0) {
    lines.push("entities:");
    for (const ent of fm.entities) {
      lines.push(`  - id: ${esc(ent.id)}`);
      lines.push(`    label: ${esc(ent.label)}`);
      lines.push(`    type: ${ent.type}`);
    }
  } else {
    lines.push("entities: []");
  }

  if (fm.relations.length > 0) {
    lines.push("relations:");
    for (const rel of fm.relations) {
      lines.push(`  - target: ${esc(rel.target)}`);
      lines.push(`    relation: ${rel.relation}`);
    }
  } else {
    lines.push("relations: []");
  }

  lines.push(`source_commits: [${fm.source_commits.map(esc).join(", ")}]`);
  lines.push(`source_prs: [${fm.source_prs.map(esc).join(", ")}]`);
  lines.push(`source_files: [${fm.source_files.map(esc).join(", ")}]`);
  lines.push(`confidence: ${fm.confidence}`);
  lines.push(`updated_at: ${esc(fm.updated_at)}`);
  lines.push("---", "");

  const full = `${lines.join("\n")}\n${body.trim()}\n`;
  const allLines = full.split("\n");
  if (allLines.length <= maxLines) {
    return full;
  }
  // Enforce <= maxLines cleanly without cutting off frontmatter
  return [...allLines.slice(0, maxLines - 1), ""].join("\n");
}

/**
 * Splits a Markdown note into heading-aware semantic chunks (~800-1200 chars each)
 * with contextual header prefix for higher embedding recall.
 */
export function chunkMarkdownNote(
  title: string,
  repo: string,
  summary: string,
  body: string
): MarkdownChunk[] {
  const sections = body.split(/(?=^#{1,3}\s)/m).map((s) => s.trim()).filter(Boolean);
  const chunks: MarkdownChunk[] = [];
  let idx = 0;

  if (sections.length === 0) {
    return [
      {
        chunkIndex: 0,
        heading: title,
        content: `[Repo: ${repo}] ${title}\n${summary}\n\n${body}`.trim(),
      },
    ];
  }

  for (const section of sections) {
    const firstLine = section.split("\n")[0] ?? "";
    const heading = firstLine.startsWith("#")
      ? firstLine.replace(/^#+\s*/, "").trim()
      : title;

    const contextualPrefix = `[Repo: ${repo} | Note: ${title} | Section: ${heading}]\n`;
    if (section.length <= 1200) {
      chunks.push({
        chunkIndex: idx++,
        heading,
        content: contextualPrefix + section,
      });
    } else {
      // Split long section by paragraphs
      const paragraphs = section.split(/\n\n+/);
      let buffer = "";
      for (const para of paragraphs) {
        if ((buffer + "\n\n" + para).length > 1100 && buffer.length > 0) {
          chunks.push({
            chunkIndex: idx++,
            heading,
            content: contextualPrefix + buffer.trim(),
          });
          buffer = para;
        } else {
          buffer = buffer ? `${buffer}\n\n${para}` : para;
        }
      }
      if (buffer.trim()) {
        chunks.push({
          chunkIndex: idx++,
          heading,
          content: contextualPrefix + buffer.trim(),
        });
      }
    }
  }

  return chunks;
}

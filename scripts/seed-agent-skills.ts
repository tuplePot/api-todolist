/**
 * Seed Agent Skills from the `.md` files in `scripts/agent-skills/`.
 *
 * Each file is one role's shared prompt, with a small front matter block:
 *
 *   ---
 *   name: QA Engineer SKILLS
 *   role: QA Engineer
 *   description: One line shown in the skills list.
 *   ---
 *   # {{AGENT_NAME}} — QA Engineer
 *   ...
 *
 * For each file:
 *   - No skill for the role yet → create it. The API links every agent of
 *     that role that has no skill (their old per-agent prompt is dropped).
 *   - A skill already exists → left alone (use --update to overwrite its
 *     prompt, name and description from the file).
 * Then any active agent of that role still without a skill is linked to it.
 *
 * Goes through the running API (same auth as import:agents: API_KEY /
 * API_USER_ID from .env). Idempotent.
 *
 * Run:
 *   bun run seed:agent-skills --workspaces   # list your workspaces
 *   bun run seed:agent-skills --dry          # show the plan, write nothing
 *   bun run seed:agent-skills                # create missing skills + link
 *   bun run seed:agent-skills --update       # also overwrite existing skills
 *   bun run seed:agent-skills --update --only=flutter-developer   # one file
 *
 * Env (optional): IMPORT_API_URL, WORKSPACE_ID (default: personal workspace).
 */

import fs from "node:fs";
import path from "node:path";
import {
	roleKeyOf,
	SKILL_PROMPT_MAX,
} from "../src/modules/agent-skills/prompt";

interface Envelope<T> {
	success: boolean;
	message: string;
	data: T;
	errors?: unknown;
}

type WorkspaceDoc = { _id: string; name: string; type: "personal" | "team" };
type SkillDoc = { _id: string; name: string; role: string };
type AgentDoc = {
	_id: string;
	slug: string;
	name: string;
	role: string;
	isArchived: boolean;
	skill: { _id: string } | string | null;
};
type SkillFile = {
	file: string;
	name: string;
	role: string;
	description?: string;
	prompt: string;
};

const argv = process.argv.slice(2);
const args = new Set(argv);
const DRY = args.has("--dry");
const UPDATE = args.has("--update");
const LIST_WORKSPACES = args.has("--workspaces");
const ONLY = new Set(
	(argv.find((a) => a.startsWith("--only="))?.slice(7) ?? "")
		.split(",")
		.map((s) => s.trim().replace(/\.md$/, ""))
		.filter(Boolean),
);

const SKILLS_DIR = path.join(import.meta.dir, "agent-skills");
const API_URL = (
	process.env.IMPORT_API_URL ?? `http://localhost:${process.env.PORT ?? 5000}`
).replace(/\/+$/, "");
const API_KEY = process.env.API_KEY;
const ACTING_USER = process.env.API_USER_ID;

async function api<T>(
	method: string,
	route: string,
	body?: unknown,
): Promise<T> {
	let res: Response;
	try {
		res = await fetch(`${API_URL}/api${route}`, {
			method,
			headers: {
				"Content-Type": "application/json",
				"x-api-key": API_KEY as string,
				...(ACTING_USER ? { "x-user-id": ACTING_USER } : {}),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	} catch (err) {
		throw new Error(
			`Cannot reach the API at ${API_URL}. Is it running (bun run dev)?`,
			{ cause: err },
		);
	}
	const json = (await res.json().catch(() => null)) as Envelope<T> | null;
	if (!res.ok || !json?.success) {
		const detail = json?.errors ? ` ${JSON.stringify(json.errors)}` : "";
		throw new Error(
			`${method} ${route} → ${res.status} ${json?.message ?? res.statusText}${detail}`,
		);
	}
	return json.data;
}

/** Parse `---` front matter (simple `key: value` lines) and the body. */
function readSkillFile(file: string): SkillFile {
	const raw = fs
		.readFileSync(path.join(SKILLS_DIR, file), "utf8")
		.replace(/^﻿/, "")
		.replace(/\r\n/g, "\n");
	const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
	if (!m) throw new Error(`${file}: missing front matter (--- ... ---)`);
	const meta: Record<string, string> = {};
	for (const line of m[1].split("\n")) {
		const kv = line.match(/^(\w+):\s*(.*)$/);
		if (kv) meta[kv[1]] = kv[2].trim();
	}
	const prompt = m[2].trim();
	if (!meta.role) throw new Error(`${file}: front matter needs "role"`);
	if (!prompt) throw new Error(`${file}: prompt is empty`);
	if (prompt.length > SKILL_PROMPT_MAX)
		throw new Error(
			`${file}: prompt is ${prompt.length} chars, max is ${SKILL_PROMPT_MAX}`,
		);
	return {
		file,
		role: meta.role.slice(0, 120),
		name: (meta.name || meta.role).slice(0, 80),
		description: meta.description?.slice(0, 500),
		prompt,
	};
}

async function resolveWorkspace(): Promise<string> {
	const workspaces = await api<WorkspaceDoc[]>("GET", "/workspaces");
	if (LIST_WORKSPACES) {
		console.log("Your workspaces:");
		for (const w of workspaces)
			console.log(`  ${w._id}  ${w.type.padEnd(8)}  ${w.name}`);
		process.exit(0);
	}
	const wanted = process.env.WORKSPACE_ID;
	const target = wanted
		? workspaces.find((w) => w._id === wanted)
		: workspaces.find((w) => w.type === "personal");
	if (!target)
		throw new Error(
			wanted
				? `Workspace ${wanted} not found for this user. Run with --workspaces.`
				: "No personal workspace found. Run with --workspaces and set WORKSPACE_ID.",
		);
	console.log(`Workspace: ${target.name} (${target._id})`);
	return target._id;
}

async function main() {
	if (!API_KEY)
		throw new Error(
			"API_KEY is not set. Run this from api-todolist-personal so Bun loads .env.",
		);

	const files = fs
		.readdirSync(SKILLS_DIR)
		.filter((f) => f.endsWith(".md"))
		.filter((f) => ONLY.size === 0 || ONLY.has(f.replace(/\.md$/, "")))
		.sort()
		.map(readSkillFile);
	if (ONLY.size > 0 && files.length === 0)
		throw new Error(`--only matched no file in ${SKILLS_DIR}`);
	const workspace = await resolveWorkspace();
	console.log(
		`API:       ${API_URL}${DRY ? "   (dry run)" : ""}\nFiles:     ${files.length} in ${SKILLS_DIR}\n`,
	);

	const [skills, agents] = await Promise.all([
		api<SkillDoc[]>("GET", `/agent-skills?workspace=${workspace}`),
		api<AgentDoc[]>("GET", `/agents?workspace=${workspace}`),
	]);
	const skillByRole = new Map(skills.map((s) => [roleKeyOf(s.role), s]));
	const counts = { created: 0, updated: 0, kept: 0, linked: 0, failed: 0 };

	for (const f of files) {
		const key = roleKeyOf(f.role);
		const roleAgents = agents.filter(
			(a) => !a.isArchived && roleKeyOf(a.role) === key,
		);
		const names = roleAgents.map((a) => a.name).join(", ") || "no agents yet";
		const label = `${f.role} (${names})`;

		try {
			let skillId = skillByRole.get(key)?._id ?? null;

			if (!skillId) {
				if (!DRY) {
					const created = await api<SkillDoc & { linkedAgents: number }>(
						"POST",
						"/agent-skills",
						{
							name: f.name,
							role: f.role,
							description: f.description,
							prompt: f.prompt,
							workspace,
						},
					);
					skillId = created._id;
					counts.linked += created.linkedAgents;
				}
				counts.created++;
				console.log(`+ skill  ${label}  ← ${f.file}`);
			} else if (UPDATE) {
				if (!DRY)
					await api("PATCH", `/agent-skills/${skillId}`, {
						name: f.name,
						prompt: f.prompt,
						...(f.description ? { description: f.description } : {}),
					});
				counts.updated++;
				console.log(`~ skill  ${label}  ← ${f.file}`);
			} else {
				counts.kept++;
				console.log(`= skill  ${label}  (exists; --update to overwrite)`);
			}

			// Link agents of this role that still have no skill.
			if (!skillId) {
				if (DRY)
					for (const a of roleAgents) console.log(`    ~ link ${a.slug}`);
				continue;
			}
			const current = await api<AgentDoc[]>(
				"GET",
				`/agents?workspace=${workspace}`,
			);
			for (const a of current) {
				if (a.isArchived || a.skill || roleKeyOf(a.role) !== key) continue;
				if (!DRY) await api("PATCH", `/agents/${a._id}`, { skill: skillId });
				counts.linked++;
				console.log(`    ~ link ${a.slug}`);
			}
		} catch (err) {
			counts.failed++;
			console.error(`! fail   ${label}\n         ${(err as Error).message}`);
		}
	}

	console.log(
		`\nSkills: ${counts.created} created, ${counts.updated} updated, ${counts.kept} kept. Agents linked: ${counts.linked}. Failed: ${counts.failed}.`,
	);
	if (counts.failed > 0) process.exitCode = 1;
}

main().catch((err) => {
	console.error(`\n${(err as Error).message}`);
	process.exitCode = 1;
});

/**
 * Seed AI agents from the `.json` files in `scripts/agents/`, one agent per file.
 *
 *   {
 *     "slug": "mia-dolphin-flutter",      // unique per workspace, never renamed
 *     "name": "Mia",
 *     "role": "Flutter Developer",        // links the skill of this role
 *     "team": "DolphinLaundry",           // agent team (room) by name, optional
 *     "projects": ["DLM"],                // extra projects by key or name, optional
 *     "mission": "...", "color": "#00b4d8", "gender": "female",
 *     "model": "opus", "effort": "high", "projectAccess": "edit",
 *     "extraTools": [], "extraFolders": [], "position": 24
 *   }
 *
 * For each file:
 *   - No agent with that slug yet → create it. The API links the active skill
 *     of its role (seed skills first: `bun run seed:agent-skills`).
 *   - The agent exists (archived included) → left alone (use --update to
 *     overwrite it from the file; its skill link is not touched).
 *
 * Goes through the running API (same auth as seed:agent-skills: API_KEY /
 * API_USER_ID from .env). Idempotent.
 *
 * Run:
 *   bun run seed:agents --workspaces          # list your workspaces
 *   bun run seed:agents --dry                 # show the plan, write nothing
 *   bun run seed:agents                       # create missing agents
 *   bun run seed:agents --update              # also overwrite existing agents
 *   bun run seed:agents --only=mia-dolphin-flutter   # one file (comma list ok)
 *
 * Env (optional): IMPORT_API_URL, WORKSPACE_ID (default: personal workspace).
 */

import fs from "node:fs";
import path from "node:path";

interface Envelope<T> {
	success: boolean;
	message: string;
	data: T;
	errors?: unknown;
}

type WorkspaceDoc = { _id: string; name: string; type: "personal" | "team" };
type NamedDoc = { _id: string; name: string };
type ProjectDoc = NamedDoc & { key: string };
type AgentDoc = { _id: string; slug: string; isArchived: boolean };
type AgentFile = {
	file: string;
	slug: string;
	name: string;
	role: string;
	team?: string | null;
	projects?: string[];
	mission?: string;
	color?: string;
	gender?: "male" | "female" | null;
	vrm?: string | null;
	model?: string | null;
	effort?: string | null;
	projectAccess?: "none" | "read" | "edit";
	extraTools?: string[];
	extraFolders?: string[];
	position?: number;
};

const argv = process.argv.slice(2);
const args = new Set(argv);
const DRY = args.has("--dry");
const UPDATE = args.has("--update");
const LIST_WORKSPACES = args.has("--workspaces");
const ONLY = new Set(
	(argv.find((a) => a.startsWith("--only="))?.slice(7) ?? "")
		.split(",")
		.map((s) => s.trim().replace(/\.json$/, ""))
		.filter(Boolean),
);

const AGENTS_DIR = path.join(import.meta.dir, "agents");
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

function readAgentFile(file: string): AgentFile {
	const raw = fs
		.readFileSync(path.join(AGENTS_DIR, file), "utf8")
		.replace(/^﻿/, "");
	const data = JSON.parse(raw) as Omit<AgentFile, "file">;
	for (const key of ["slug", "name", "role"] as const)
		if (!data[key]) throw new Error(`${file}: "${key}" is required`);
	return { ...data, file };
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
			"API_KEY is not set. Run this from api-memoria-personal so Bun loads .env.",
		);

	const files = fs
		.readdirSync(AGENTS_DIR)
		.filter((f) => f.endsWith(".json"))
		.filter((f) => ONLY.size === 0 || ONLY.has(f.replace(/\.json$/, "")))
		.sort()
		.map(readAgentFile);
	if (ONLY.size > 0 && files.length === 0)
		throw new Error(`--only matched no file in ${AGENTS_DIR}`);

	const workspace = await resolveWorkspace();
	console.log(
		`API:       ${API_URL}${DRY ? "   (dry run)" : ""}\nFiles:     ${files.length} in ${AGENTS_DIR}\n`,
	);

	const [teams, projects, agents] = await Promise.all([
		api<NamedDoc[]>("GET", `/agent-teams?workspace=${workspace}`),
		api<ProjectDoc[]>("GET", `/projects?workspace=${workspace}`),
		api<AgentDoc[]>(
			"GET",
			`/agents?workspace=${workspace}&includeArchived=true`,
		),
	]);
	const teamByName = new Map(teams.map((t) => [t.name.toLowerCase(), t._id]));
	const projectByRef = new Map<string, string>();
	for (const p of projects) {
		projectByRef.set(p.key.toLowerCase(), p._id);
		projectByRef.set(p.name.toLowerCase(), p._id);
	}
	const agentBySlug = new Map(agents.map((a) => [a.slug, a]));
	const counts = { created: 0, updated: 0, kept: 0, failed: 0 };

	for (const f of files) {
		const label = `${f.slug.padEnd(22)} ${f.name}, ${f.role}`;
		try {
			const team = f.team ? teamByName.get(f.team.toLowerCase()) : null;
			if (f.team && !team)
				throw new Error(`Agent team "${f.team}" not found in this workspace`);
			const projectIds = (f.projects ?? []).map((ref) => {
				const id = projectByRef.get(ref.toLowerCase());
				if (!id)
					throw new Error(`Project "${ref}" not found (use key or name)`);
				return id;
			});

			const fields = {
				name: f.name,
				role: f.role,
				team: team ?? null,
				projects: projectIds,
				...(f.mission !== undefined ? { mission: f.mission } : {}),
				...(f.color ? { color: f.color } : {}),
				...(f.gender !== undefined ? { gender: f.gender } : {}),
				...(f.vrm !== undefined ? { vrm: f.vrm } : {}),
				...(f.model !== undefined ? { model: f.model } : {}),
				...(f.effort !== undefined ? { effort: f.effort } : {}),
				projectAccess: f.projectAccess ?? "none",
				extraTools: f.extraTools ?? [],
				extraFolders: f.extraFolders ?? [],
				...(f.position !== undefined ? { position: f.position } : {}),
			};

			const existing = agentBySlug.get(f.slug);
			if (!existing) {
				if (!DRY)
					await api("POST", "/agents", {
						...fields,
						slug: f.slug,
						workspace,
					});
				counts.created++;
				console.log(`+ agent  ${label}  ← ${f.file}`);
			} else if (UPDATE) {
				if (!DRY) await api("PATCH", `/agents/${existing._id}`, fields);
				counts.updated++;
				console.log(`~ agent  ${label}  ← ${f.file}`);
			} else {
				counts.kept++;
				console.log(
					`= agent  ${label}  (exists${existing.isArchived ? ", archived" : ""}; --update to overwrite)`,
				);
			}
		} catch (err) {
			counts.failed++;
			console.error(`! fail   ${label}\n         ${(err as Error).message}`);
		}
	}

	console.log(
		`\nAgents: ${counts.created} created, ${counts.updated} updated, ${counts.kept} kept. Failed: ${counts.failed}.`,
	);
	if (counts.failed > 0) process.exitCode = 1;
}

main().catch((err) => {
	console.error(`\n${(err as Error).message}`);
	process.exitCode = 1;
});

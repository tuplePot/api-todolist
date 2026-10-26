import crypto from "node:crypto";
import { fail, ok } from "../../libs/response";
import { Agent } from "../agents/schema";
import { Project } from "../projects/schema";
import { Task } from "../tasks/schema";
import { User } from "../users/model";
import { Workspace } from "../workspaces/model";
import { OfficeConnection } from "./schema";
import type { OfficeUser } from "./types";

export const OFFICE_TOKEN_PREFIX = "kai_";
const PAIR_TTL_MS = 10 * 60 * 1000;
const POLL_INTERVAL_S = 3;
const TOUCH_EVERY_MS = 5 * 60 * 1000;
// No 0/O/1/I so the code is easy to read out loud.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const sha256 = (s: string) =>
	crypto.createHash("sha256").update(s).digest("hex");
const randomToken = (bytes = 32) =>
	crypto.randomBytes(bytes).toString("base64url");

function pairCode() {
	const bytes = crypto.randomBytes(8);
	const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]);
	return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

const isLive = (expiresAt?: Date | null) =>
	!!expiresAt && expiresAt.getTime() > Date.now();

// ─── Office-token scope ──────────────────────────────────────────────────────
// An office token may only do what the AI office needs: read agents/projects/
// tickets, move a ticket's status, and comment on it. It works in every TEAM
// workspace of the user who allowed it (where agents get tickets assigned);
// the personal workspace is never part of it. Which project an agent works on
// is decided by its room (agent team), not by the connection.

const TASK_ID = /^\/api\/tasks\/([0-9a-f]{24})$/i;
const TASK_STATUS = /^\/api\/tasks\/([0-9a-f]{24})\/status$/i;
const TASK_COMMENT = /^\/api\/tasks\/([0-9a-f]{24})\/comments$/i;
const PROJECT_ID = /^\/api\/projects\/([0-9a-f]{24})$/i;

/** Team workspaces the user belongs to: the office's whole reach. */
async function officeWorkspaces(userId: string) {
	return Workspace.find(
		{ "members.user": userId, type: "team" },
		{ name: 1, type: 1 },
	)
		.sort({ createdAt: 1 })
		.lean();
}

async function workspaceOf(model: "task" | "project" | "agent", id: string) {
	const M = model === "task" ? Task : model === "project" ? Project : Agent;
	const doc = await (M as typeof Task)
		.findById(id, { workspace: 1 })
		.lean<{ workspace?: { toString(): string } }>();
	return doc?.workspace?.toString() ?? null;
}

const workspaceList = (list: { _id: unknown; name: string; type: string }[]) =>
	list.map((w) => ({ _id: w._id, name: w.name, type: w.type }));

export abstract class OfficeService {
	/** Office token → acting user, or null when unknown/revoked. */
	static async authenticate(token: string): Promise<OfficeUser | null> {
		if (!token.startsWith(OFFICE_TOKEN_PREFIX)) return null;
		const conn = await OfficeConnection.findOne({
			tokenHash: sha256(token),
			status: "active",
		}).lean();
		if (!conn?.user) return null;
		const last = conn.lastUsedAt?.getTime() ?? 0;
		if (Date.now() - last > TOUCH_EVERY_MS) {
			void OfficeConnection.updateOne(
				{ _id: conn._id },
				{ lastUsedAt: new Date() },
			).catch(() => {});
		}
		return {
			sub: conn.user.toString(),
			email: "office@kantor-ai",
			role: "office",
			officeId: conn._id.toString(),
		};
	}

	/** Why this office request is not allowed, or null when it is. */
	static async scopeError(
		office: OfficeUser,
		method: string,
		pathname: string,
		query: Record<string, string | undefined>,
	): Promise<string | null> {
		const path = pathname.replace(/\/+$/, "") || "/";
		const denied = "This office connection is not allowed to do that";
		const outside = "This office connection only works in your team workspaces";

		if (path === "/api/office/me" && (method === "GET" || method === "DELETE"))
			return null;

		const allowed = new Set(
			(await officeWorkspaces(office.sub)).map((w) => String(w._id)),
		);
		const inScope = (ws: string | null | undefined) =>
			ws && allowed.has(ws) ? null : outside;

		if (method === "GET") {
			if (path === "/api/agents/export" || path === "/api/projects")
				return inScope(query.workspace);
			if (path === "/api/tasks") {
				if (query.workspace) return inScope(query.workspace);
				if (query.assignedAgent)
					return inScope(await workspaceOf("agent", query.assignedAgent));
				if (query.project)
					return inScope(await workspaceOf("project", query.project));
				return outside;
			}
			const p = path.match(PROJECT_ID);
			if (p) return inScope(await workspaceOf("project", p[1]));
			const tk = path.match(TASK_ID);
			if (tk) return inScope(await workspaceOf("task", tk[1]));
			return denied;
		}
		// Creating a ticket: the body decides the workspace, so the tasks route
		// finishes the check with `createError` once the body is validated.
		if (method === "POST" && path === "/api/tasks") return null;
		const st = method === "PATCH" && path.match(TASK_STATUS);
		const cm = method === "POST" && path.match(TASK_COMMENT);
		const id = (st || cm || [])[1];
		if (id) return inScope(await workspaceOf("task", id));
		return denied;
	}

	/**
	 * Why this office may not create this ticket, or null when it may. The office
	 * only creates hand-off tickets (e.g. "QA, please test this"): in a team
	 * workspace, inside a project, assigned to an AI agent.
	 */
	static async createError(
		office: OfficeUser,
		body: { workspace: string; project?: string | null; assignedAgent?: string | null },
	): Promise<string | null> {
		const allowed = (await officeWorkspaces(office.sub)).some(
			(w) => String(w._id) === body.workspace,
		);
		if (!allowed)
			return "This office connection only works in your team workspaces";
		if (!body.project || !body.assignedAgent)
			return "The office can only create a ticket in a project, assigned to an AI agent";
		return null;
	}

	// ─── Pairing (called by the office, no login) ──────────────────────────────

	static async start(deviceName: string) {
		const deviceCode = randomToken();
		let code = pairCode();
		for (let i = 0; i < 5; i++) {
			const taken = await OfficeConnection.exists({
				pairCode: code,
				status: { $in: ["pending", "approved"] },
			});
			if (!taken) break;
			code = pairCode();
		}
		await OfficeConnection.create({
			deviceName,
			pairCode: code,
			deviceCodeHash: sha256(deviceCode),
			expiresAt: new Date(Date.now() + PAIR_TTL_MS),
		});
		return ok(
			{
				pairCode: code,
				deviceCode,
				expiresIn: PAIR_TTL_MS / 1000,
				interval: POLL_INTERVAL_S,
			},
			"Pairing started",
		);
	}

	/** The office polls this until the owner allowed (token, once) or denied. */
	static async poll(deviceCode: string) {
		const conn = await OfficeConnection.findOne({
			deviceCodeHash: sha256(deviceCode),
		});
		if (!conn) return fail(410, "Pairing expired. Start again.");
		if (conn.status === "denied")
			return ok({ status: "denied" as const }, "Pairing denied");
		if (
			(conn.status === "pending" || conn.status === "approved") &&
			!isLive(conn.expiresAt)
		)
			return fail(410, "Pairing expired. Start again.");
		if (conn.status === "pending")
			return ok({ status: "pending" as const }, "Waiting for approval");
		if (conn.status !== "approved")
			return fail(410, "This pairing was already used.");

		const token = `${OFFICE_TOKEN_PREFIX}${randomToken()}`;
		conn.tokenHash = sha256(token);
		conn.status = "active";
		conn.expiresAt = null;
		conn.lastUsedAt = new Date();
		await conn.save();
		const [workspaces, user] = await Promise.all([
			officeWorkspaces(String(conn.user)),
			User.findById(conn.user, { name: 1, email: 1 }).lean(),
		]);
		return ok(
			{
				status: "active" as const,
				token,
				connectionId: conn.id as string,
				workspaces: workspaceList(workspaces),
				user: user ? { name: user.name, email: user.email } : null,
			},
			"Office connected",
		);
	}

	// ─── Approval (josh-vault, logged-in owner) ─────────────────────────────────

	private static async pendingByCode(code: string) {
		const conn = await OfficeConnection.findOne({
			pairCode: code,
			status: "pending",
		});
		return conn && isLive(conn.expiresAt) ? conn : null;
	}

	static async getPending(code: string) {
		const conn = await this.pendingByCode(code);
		if (!conn)
			return fail(
				404,
				"This code is unknown or expired. Start again in the office.",
			);
		return ok(
			{
				pairCode: conn.pairCode,
				deviceName: conn.deviceName,
				createdAt: (conn as unknown as { createdAt: Date }).createdAt,
				expiresAt: conn.expiresAt,
			},
			"Pairing request",
		);
	}

	static async approve(code: string, user: { sub: string; role?: string }) {
		if (user.role === "office" || user.role === "service")
			return fail(403, "Only a signed-in person can connect an office");
		const conn = await this.pendingByCode(code);
		if (!conn)
			return fail(
				404,
				"This code is unknown or expired. Start again in the office.",
			);
		if ((await officeWorkspaces(user.sub)).length === 0)
			return fail(
				400,
				"You have no team workspace yet: the office works on team projects only",
			);

		conn.set({
			status: "approved",
			user: user.sub,
			workspace: null,
			approvedAt: new Date(),
			expiresAt: new Date(Date.now() + PAIR_TTL_MS),
		});
		await conn.save();
		return ok({ status: "approved" }, "Office allowed");
	}

	static async deny(code: string, user: { sub: string; role?: string }) {
		if (user.role === "office")
			return fail(403, "Only a signed-in person can do that");
		const conn = await this.pendingByCode(code);
		if (!conn) return fail(404, "This code is unknown or expired.");
		conn.status = "denied";
		await conn.save();
		return ok({ status: "denied" }, "Office denied");
	}

	// ─── Connected offices (josh-vault) ─────────────────────────────────────────

	static async list(userId: string) {
		const list = await OfficeConnection.find(
			{ user: userId, status: "active" },
			{ deviceName: 1, approvedAt: 1, lastUsedAt: 1, createdAt: 1 },
		)
			.sort({ approvedAt: -1 })
			.lean();
		return ok(list, "Connected offices");
	}

	static async revoke(id: string, user: { sub: string; role?: string }) {
		if (user.role === "office")
			return fail(403, "Use DELETE /office/me to disconnect this office");
		const conn = await OfficeConnection.findOne({
			_id: id,
			user: user.sub,
			status: "active",
		});
		if (!conn) return fail(404, "Connection not found");
		conn.set({ status: "revoked", tokenHash: null, revokedAt: new Date() });
		await conn.save();
		return ok({ status: "revoked" }, "Office disconnected");
	}

	// ─── The office itself ──────────────────────────────────────────────────────

	static async me(office: OfficeUser) {
		const [conn, workspaces, user] = await Promise.all([
			OfficeConnection.findById(office.officeId, {
				deviceName: 1,
				approvedAt: 1,
			}).lean(),
			officeWorkspaces(office.sub),
			User.findById(office.sub, { name: 1, email: 1 }).lean(),
		]);
		return ok(
			{
				connectionId: office.officeId,
				deviceName: conn?.deviceName ?? null,
				approvedAt: conn?.approvedAt ?? null,
				workspaces: workspaceList(workspaces),
				user: user ? { name: user.name, email: user.email } : null,
			},
			"Office connection",
		);
	}

	static async disconnectSelf(office: OfficeUser) {
		await OfficeConnection.updateOne(
			{ _id: office.officeId },
			{ status: "revoked", tokenHash: null, revokedAt: new Date() },
		);
		return ok({ status: "revoked" }, "Office disconnected");
	}
}

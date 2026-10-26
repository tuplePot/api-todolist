import { Elysia, t } from "elysia";
import { guard } from "../../libs/guard";
import { fail } from "../../libs/response";
import { objectId, objectIdParam } from "../../libs/schema";
import { OfficeService } from "../office/service";
import type { OfficeUser } from "../office/types";
import {
	checklistAddBody,
	checklistUpdateBody,
	commentBody,
	moveBody,
	projectMoveBody,
	statusBody,
	taskCreate,
	taskQuery,
	taskUpdate,
	todayQuery,
} from "./model";
import { TaskService } from "./service";

export const tasksModule = new Elysia({ prefix: "/tasks" }).guard({}, (app) =>
	app
		.use(guard)
		// ── CRUD ───────────────────────────────────────────────────────────────
		.get("/", ({ user, query }) => TaskService.findAll(user.sub, query), {
			query: taskQuery,
		})
		.get(
			"/today",
			({ user, query }) => TaskService.findToday(user.sub, query),
			{ query: todayQuery },
		)
		.post(
			"/",
			async ({ user, body }) => {
				// An office token reaches here with only a coarse check; its limits
				// depend on the body, so finish the check now.
				if (user.role === "office") {
					const denied = await OfficeService.createError(
						user as OfficeUser,
						body,
					);
					if (denied) return fail(403, denied);
				}
				return TaskService.create(user.sub, body);
			},
			{ body: taskCreate },
		)
		.get(
			"/:id",
			({ user, params: { id } }) => TaskService.findById(id, user.sub),
			{
				params: objectIdParam,
			},
		)
		.patch(
			"/:id",
			({ user, params: { id }, body }) =>
				TaskService.update(id, user.sub, body),
			{
				params: objectIdParam,
				body: taskUpdate,
			},
		)
		.delete(
			"/:id",
			({ user, params: { id } }) => TaskService.remove(id, user.sub),
			{
				params: objectIdParam,
			},
		)
		// ── Quick status (triggers status_changed activity) ────────────────────
		.patch(
			"/:id/status",
			({ user, params: { id }, body }) =>
				TaskService.updateStatus(id, user.sub, body.status),
			{ params: objectIdParam, body: statusBody },
		)
		// ── Board move (status + fractional position in one write) ─────────────
		.patch(
			"/:id/move",
			({ user, params: { id }, body }) =>
				TaskService.move(id, user.sub, body.status, body.position),
			{ params: objectIdParam, body: moveBody },
		)
		// ── Project move (re-keys the ticket, may cross workspaces) ────────────
		.patch(
			"/:id/project",
			({ user, params: { id }, body }) =>
				TaskService.moveToProject(id, user.sub, body.project),
			{ params: objectIdParam, body: projectMoveBody },
		)
		// ── Checklist ──────────────────────────────────────────────────────────
		.post(
			"/:id/checklist",
			({ user, params: { id }, body }) =>
				TaskService.addChecklistItem(id, user.sub, body.text),
			{ params: objectIdParam, body: checklistAddBody },
		)
		.patch(
			"/:id/checklist/:itemId",
			({ user, params: { id, itemId }, body }) =>
				TaskService.updateChecklistItem(id, itemId, user.sub, body),
			{
				params: t.Object({ id: objectId, itemId: objectId }),
				body: checklistUpdateBody,
			},
		)
		// ── Comments (stored in the activity trail) ────────────────────────────
		.post(
			"/:id/comments",
			({ user, params: { id }, body }) =>
				TaskService.addComment(id, user.sub, body.text, body.agentId),
			{ params: objectIdParam, body: commentBody },
		)
		// ── Relations & audit ──────────────────────────────────────────────────
		.get(
			"/:id/subtasks",
			({ user, params: { id } }) => TaskService.listSubtasks(id, user.sub),
			{
				params: objectIdParam,
			},
		)
		.get(
			"/:id/activity",
			({ user, params: { id } }) => TaskService.listActivity(id, user.sub),
			{
				params: objectIdParam,
			},
		),
);

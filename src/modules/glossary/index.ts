import { Elysia } from "elysia";
import { guard } from "../../libs/guard";
import { objectIdParam } from "../../libs/schema";
import {
	glossaryBulkCreate,
	glossaryCreate,
	glossaryExists,
	glossaryQuery,
	glossaryUpdate,
} from "./model";
import { GlossaryService } from "./service";

export const glossaryModule = new Elysia({ prefix: "/glossary" }).guard(
	{},
	(app) =>
		app
			.use(guard)
			.get("/", ({ user, query }) => GlossaryService.findAll(user.sub, query), {
				query: glossaryQuery,
			})
			.post("/", ({ user, body }) => GlossaryService.create(user.sub, body), {
				body: glossaryCreate,
			})
			// Word counts per book and letter — the shelf, without the words.
			.get("/summary", ({ user }) => GlossaryService.summary(user.sub))
			// Bulk import (Bulk Add Vocabulary) — partial success, per-entry report.
			.post(
				"/bulk",
				({ user, body }) => GlossaryService.bulkCreate(user.sub, body),
				{ body: glossaryBulkCreate },
			)
			// Case-insensitive "which of these terms do I already have?"
			.post(
				"/exists",
				({ user, body }) => GlossaryService.findExisting(user.sub, body),
				{ body: glossaryExists },
			)
			.get(
				"/:id",
				({ user, params: { id } }) => GlossaryService.findById(id, user.sub),
				{ params: objectIdParam },
			)
			.patch(
				"/:id",
				({ user, params: { id }, body }) =>
					GlossaryService.update(id, user.sub, body),
				{ params: objectIdParam, body: glossaryUpdate },
			)
			.delete(
				"/:id",
				({ user, params: { id } }) => GlossaryService.remove(id, user.sub),
				{ params: objectIdParam },
			),
);
